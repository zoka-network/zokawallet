// @vitest-environment node
// The wallet's core with the real WebAssembly, a fake IndexedDB and a fake
// node: what is kept, what is sealed, and what the node is told.
import { IDBFactory } from "fake-indexeddb";
import { fixture, fixtureText, loadWasm } from "../test/wasm";
import type { Api, NodeStatus } from "./api";
import { ApiError } from "./api";
import { aad, importKey, seal, VaultStore, type StateRecord } from "./vault";
import { olderStateFormat, WalletCore, type CoreState } from "./wallet-core";

const wasm = loadWasm();
const PASSWORD = "correct horse battery";

function status(height: number, checkpoint: number | null = null): NodeStatus {
  return {
    chain_id: "zoka-quantic-testnet-v2",
    height,
    hash: "00".repeat(32),
    tip_timestamp: 0,
    hashrate_estimate_hps: 900,
    target_block_secs: 120,
    node_version: "4.0.6",
    checkpoint: checkpoint ? { height: checkpoint, block_hash: "00".repeat(32) } : null,
  };
}

class FakeNode implements Api {
  height = 0;
  pages = new Map<number, Uint8Array>();
  checkpointJson = "null";
  directory = new Map<string, string>();
  published: string[] = [];
  submitted: Uint8Array[] = [];
  refuse: string | null = null;
  calls: string[] = [];

  async status() {
    this.calls.push("status");
    return status(this.height);
  }
  async scan2(from: number) {
    this.calls.push(`scan2:${from}`);
    const page = this.pages.get(from);
    if (!page) throw new ApiError(404, "no such page");
    return page;
  }
  async checkpoint() {
    this.calls.push("checkpoint");
    return this.checkpointJson;
  }
  async resolve(short: string) {
    this.calls.push(`resolve:${short}`);
    return this.directory.get(short) ?? null;
  }
  async transaction() {
    return null;
  }
  async submit(tx: Uint8Array) {
    if (this.refuse) throw new ApiError(422, this.refuse);
    this.submitted.push(tx);
  }
  async publish(record: string) {
    this.published.push(record);
  }
}

async function setup(node = new FakeNode(), factory = new IDBFactory(), now?: () => number) {
  const store = await VaultStore.open(factory);
  const states: CoreState[] = [];
  const core = new WalletCore({ wasm, api: node, store, emit: (state) => states.push(state), now });
  await core.init();
  return { core, node, store, states, factory };
}

/** A checkpoint call the core made: over which block 1 (none on the testnet) and what came back. */
type CheckpointCall = { genesis: string | null; held: boolean | "refused"; authority?: string };

/** The real WebAssembly, with every checkpoint the core confirms recorded. */
function recordingCheckpoints(): { wasm: typeof wasm; calls: CheckpointCall[] } {
  const calls: CheckpointCall[] = [];
  const record = (genesis: string | null, confirm: () => boolean, authority?: string): boolean => {
    try {
      const held = confirm();
      calls.push({ genesis, held, authority });
      return held;
    } catch (error) {
      calls.push({ genesis, held: "refused", authority });
      throw error;
    }
  };
  class Recording extends wasm.WebWallet {
    confirmCheckpoint(json: string): boolean {
      return record(null, () => super.confirmCheckpoint(json));
    }
    confirmCheckpointOnGenesis(json: string, genesis: string): boolean {
      return record(genesis, () => super.confirmCheckpointOnGenesis(json, genesis));
    }
    confirmCheckpointOnRehearsal(json: string, genesis: string, authority: string): boolean {
      return record(genesis, () => super.confirmCheckpointOnRehearsal(json, genesis, authority), authority);
    }
  }
  return { wasm: { ...wasm, WebWallet: Recording }, calls };
}

async function until(check: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Every byte the browser keeps, as text, to look for secrets in it. */
async function dump(store: VaultStore): Promise<string> {
  const parts: unknown[] = [await store.header(), await store.active(), await store.wallets(), await store.states()];
  return JSON.stringify(parts, (_key, value) =>
    value instanceof Uint8Array ? new TextDecoder("latin1").decode(value) : value,
  );
}

describe("the wallet core", () => {
  it("derives both view keys automatically, keeps them local and refuses them while locked", async () => {
    const { core, store, node, states } = await setup();
    const phrase = core.newPhrase();
    await core.create(PASSWORD, "Main", phrase);
    const incoming = core.incomingViewKey();
    const full = core.viewKey();
    expect(incoming).toMatch(/^zqtestviewin2/);
    expect(full).toMatch(/^zqtestview2/);
    expect(incoming).not.toBe(full);
    expect(JSON.stringify(states)).not.toContain(incoming);
    expect(JSON.stringify(states)).not.toContain(full);
    expect(JSON.stringify(node.calls)).not.toContain(incoming);
    expect(await dump(store)).not.toContain(incoming);
    await core.lock();
    expect(() => core.incomingViewKey()).toThrow();
    expect(() => core.viewKey()).toThrow();
    await core.unlock(PASSWORD);
    expect(core.incomingViewKey()).toBe(incoming);
    expect(core.viewKey()).toBe(full);
    await core.lock();
  });

  it("creates a wallet whose words and name never reach the storage in the clear", async () => {
    const { core, store } = await setup();
    const phrase = core.newPhrase();
    expect(phrase.split(" ")).toHaveLength(24);
    const state = await core.create(PASSWORD, "Savings", phrase);
    expect(state.phase).toBe("open");
    expect(state.wallets).toEqual([{ id: expect.any(String), name: "Savings" }]);
    const wallet = state.wallet!;
    expect(wasm.addressKind(wallet.address, 2)).toBe("full");
    expect(wasm.addressKind(wallet.short, 2)).toBe("short");
    expect(wasm.matchesShort(wallet.address, wallet.short, 2)).toBe(true);

    // Single words may be field names too ("secret", "state"): look for the
    // phrase and every pair of words in it.
    const kept = await dump(store);
    const words = phrase.split(" ");
    expect(kept).not.toContain(phrase);
    for (let i = 1; i < words.length; i++) expect(kept).not.toContain(`${words[i - 1]} ${words[i]}`);
    expect(kept).not.toContain("Savings");
    await core.lock();
  });

  it("unlocks with the password only, and a wrong one changes nothing", async () => {
    const { core, factory, states } = await setup();
    const phrase = core.newPhrase();
    const created = await core.create(PASSWORD, "Main", phrase);
    expect((await core.lock()).phase).toBe("locked");
    await expect(core.unlock("not the password")).rejects.toThrow("Wrong password");
    // The page hears that the attempt ended (it was stuck on "Opening").
    expect(states.at(-1)).toMatchObject({ phase: "locked", busy: null });
    const again = await core.unlock(PASSWORD);
    expect(again.wallet!.address).toBe(created.wallet!.address);
    expect(await core.revealPhrase(PASSWORD)).toBe(phrase);
    await expect(core.revealPhrase("wrong password!")).rejects.toThrow("Wrong password");
    await core.lock();

    // Another tab, the same storage: it starts locked.
    const other = await setup(new FakeNode(), factory);
    expect(other.core.snapshot().phase).toBe("locked");
  });

  it("refuses short passwords and bad words", async () => {
    const { core, states } = await setup();
    await expect(core.create("short", "Main", core.newPhrase())).rejects.toThrow("10 characters");
    await expect(core.create(PASSWORD, "Main", "abandon abandon abandon")).rejects.toThrow("24 valid");
    expect(states.at(-1)).toMatchObject({ phase: "empty", busy: null });
  });

  // The recorded pages and checkpoint are of the v2 testnet, which the v3
  // protocol does not read: recorded again from the v3 testnet after its
  // genesis (HOJA-DE-RUTA, 11/11 tarde).
  it.skip("reads real testnet pages, keeps them sealed and resumes from them", async () => {
    const node = new FakeNode();
    node.height = 3;
    node.pages.set(1, fixture("scan2-from1-count3.bin"));
    node.checkpointJson = fixtureText("checkpoint.json");
    const { core, states, factory } = await setup(node);
    const phrase = core.newPhrase();
    await core.create(PASSWORD, "Main", phrase);
    await until(() => states.at(-1)?.wallet?.height === 3 && states.at(-1)?.sync.state === "idle");
    const read = core.snapshot().wallet!;
    expect(read).toMatchObject({ height: 3, tip: 3, inSync: true, spendable: 0 });
    // The real checkpoint is past block 3: kept for later, not trusted yet.
    expect(read.verified).toBe(0);
    expect(node.calls).toContain("checkpoint");
    await until(() => states.at(-1)?.wallet?.publishing === false && node.published.length === 1);
    await core.lock();

    // Opened again: block 4 is the next one asked for.
    const later = new FakeNode();
    later.height = 3;
    later.directory = new Map(node.published.map((r) => [wasm.shortOf(JSON.parse(r).address, 2), JSON.parse(r).address]));
    const second = await setup(later, factory);
    await second.core.unlock(PASSWORD);
    await until(() => later.calls.includes("checkpoint"));
    expect(later.calls.filter((c) => c.startsWith("scan2"))).toEqual([]);
    expect(second.core.snapshot().wallet!.height).toBe(3);
    await second.core.lock();
  });

  it("adds an address, publishes it and keeps it after locking", async () => {
    const { core, node, states, factory } = await setup();
    const created = await core.create(PASSWORD, "Main", core.newPhrase());
    expect(created.wallet).toMatchObject({ extra: [], canAddAddress: true });
    await until(() => states.at(-1)?.wallet?.published === true);
    const added = await core.addAddress();
    const extra = added.wallet!.extra;
    expect(extra).toHaveLength(1);
    expect(extra[0]).toMatchObject({ index: 1 });
    expect(extra[0]!.full).not.toBe(created.wallet!.address);
    expect(wasm.shortOf(extra[0]!.full, 2)).toBe(extra[0]!.short);
    // Its short form is published like the main one's.
    await until(() => states.at(-1)?.wallet?.extra[0]?.published === true);
    expect(node.published.map((r) => JSON.parse(r).address)).toContain(extra[0]!.full);
    await core.lock();

    // Opened again, here or in another tab: the same addresses.
    const again = await setup(new FakeNode(), factory);
    const reopened = await again.core.unlock(PASSWORD);
    expect(reopened.wallet!.extra.map((a) => a.full)).toEqual([extra[0]!.full]);
    for (let i = 2; i < 8; i++) await again.core.addAddress();
    expect(again.core.snapshot().wallet!.canAddAddress).toBe(false);
    await expect(again.core.addAddress()).rejects.toThrow("at most 8");
    // The lock waits its turn: the stamps of the addresses being published
    // run meanwhile (seconds each).
    await again.core.lock();
  }, 180_000);

  // Bug bounty (26/12/2026): a restore opened the main address only, and an
  // address added later is read from then on.
  it("restores with every address its words gave out, all there before the first page", async () => {
    // A node that knows every address already, so none needs a stamp here.
    const node = new FakeNode();
    const known = (phrase: string, count: number) => {
      const probe = new wasm.WebWallet(phrase, 2, new Uint8Array());
      while (probe.addresses() < count) probe.addAddress();
      const fulls = Array.from({ length: count }, (_, i) => probe.addressAt(i));
      fulls.forEach((full, i) => node.directory.set(probe.shortAddressAt(i), full));
      probe.free();
      return fulls;
    };
    const phrase = wasm.newPhrase();
    const fulls = known(phrase, 3);
    const { core, factory } = await setup(node);
    const created = await core.create(PASSWORD, "Main", phrase, 3);
    expect(created.wallet!.height).toBe(0);
    expect(created.wallet!.address).toBe(fulls[0]);
    expect(created.wallet!.extra.map((a) => [a.index, a.full])).toEqual([
      [1, fulls[1]],
      [2, fulls[2]],
    ]);
    await core.lock();

    // The count is kept with the words: opened again, the same three.
    const again = await setup(node, factory);
    expect((await again.core.unlock(PASSWORD)).wallet!.extra).toHaveLength(2);
    // Read again on request: from block 1, with all of them.
    const read = await again.core.readAgain();
    expect(read).toMatchObject({ phase: "open", wallet: { height: 0 } });
    expect(read.wallet!.extra.map((a) => a.full)).toEqual(fulls.slice(1));
    const other = wasm.newPhrase();
    known(other, 5);
    expect((await again.core.addWallet("Two", other, 5)).wallet!.extra).toHaveLength(4);
    for (const wrong of [0, 9, 2.5, Number.NaN]) {
      await expect(again.core.addWallet("Bad", wasm.newPhrase(), wrong)).rejects.toThrow("1 to 8 addresses");
    }
    // Control: without a count, the main address only.
    const third = wasm.newPhrase();
    known(third, 1);
    expect((await again.core.addWallet("Three", third)).wallet!.extra).toEqual([]);
    await again.core.lock();
  });

  it("publishes its short address with a stamp found here, and only once", async () => {
    const { core, node, states } = await setup();
    const state = await core.create(PASSWORD, "Main", core.newPhrase());
    const short = state.wallet!.short;
    await until(() => node.published.length === 1 && states.at(-1)?.wallet?.published === true);
    const record = node.published[0]!;
    // The stamp is a u64: it travels as the WebAssembly wrote it, not as a
    // JavaScript number that would round it.
    expect(record).toMatch(/^\{"address":"[A-Za-z0-9]+","stamp":\d+\}$/);
    expect(wasm.shortOf(JSON.parse(record).address, 2)).toBe(short);
    core.refresh();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(node.published).toHaveLength(1);
    await core.lock();
  });

  // Decided on 10/12: a full directory drops the entry nobody used for the
  // longest time, so an open wallet notes its address again after a week.
  it("notes its address again after a week: a lookup if kept, a stamp if dropped", async () => {
    const week = 7 * 24 * 60 * 60_000;
    let clock = Date.now();
    const { core, node, states } = await setup(new FakeNode(), new IDBFactory(), () => clock);
    const state = await core.create(PASSWORD, "Main", core.newPhrase());
    const short = state.wallet!.short;
    await until(() => node.published.length === 1 && states.at(-1)?.wallet?.published === true);
    node.directory.set(short, JSON.parse(node.published[0]!).address);
    const lookups = () => node.calls.filter((call) => call === `resolve:${short}`).length;
    const first = lookups();

    // Within the week: nothing.
    core.refresh();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(lookups()).toBe(first);

    // A week later the node still has it: one lookup, no new record.
    clock += week;
    core.refresh();
    await until(() => lookups() === first + 1 && states.at(-1)?.wallet?.publishing === false);
    expect(node.published).toHaveLength(1);

    // Another week, and a full node had dropped it: noted again.
    node.directory.delete(short);
    clock += week;
    core.refresh();
    await until(() => node.published.length === 2);
    expect(wasm.shortOf(JSON.parse(node.published[1]!).address, 2)).toBe(short);
    await core.lock();
  });

  it("does not stamp an address a node already knows", async () => {
    const node = new FakeNode();
    const phrase = loadWasm().newPhrase();
    const probe = new wasm.WebWallet(phrase, 2, new Uint8Array());
    node.directory.set(probe.shortAddress(), probe.address());
    probe.free();
    const { core, states } = await setup(node);
    await core.create(PASSWORD, "Main", phrase);
    await until(() => states.at(-1)?.wallet?.published === true);
    expect(node.published).toEqual([]);
    await core.lock();
  });

  it("keeps several wallets, refuses the same one twice and forgets them", async () => {
    const { core, store } = await setup();
    const first = core.newPhrase();
    const second = core.newPhrase();
    const a = (await core.create(PASSWORD, "Main", first)).wallet!;
    const b = (await core.addWallet("Savings", second)).wallet!;
    expect(b.address).not.toBe(a.address);
    expect(core.snapshot().wallets.map((w) => w.name)).toEqual(["Main", "Savings"]);
    await expect(core.addWallet("Again", first.toUpperCase())).rejects.toThrow("already in this browser");

    const back = await core.switchWallet(a.id);
    expect(back.wallet!.address).toBe(a.address);
    await core.renameWallet(b.id, "  Rainy   day ");
    expect(core.snapshot().wallets.map((w) => w.name)).toEqual(["Main", "Rainy day"]);

    // Locked and opened again: the last one used comes back.
    await core.switchWallet(b.id);
    await core.lock();
    expect((await core.unlock(PASSWORD)).wallet!.address).toBe(b.address);

    const left = await core.removeWallet(b.id);
    expect(left.wallets.map((w) => w.name)).toEqual(["Main"]);
    expect(left.wallet!.address).toBe(a.address);
    await expect(core.removeWallet(a.id)).rejects.toThrow("only wallet");

    expect((await core.forgetAll()).phase).toBe("empty");
    expect(await store.header()).toBeUndefined();
    expect(await store.wallets()).toEqual([]);
  });

  it("changes the password by sealing everything again", async () => {
    const { core } = await setup();
    const phrase = core.newPhrase();
    await core.create(PASSWORD, "Main", phrase);
    await core.addWallet("Two", core.newPhrase());
    await expect(core.changePassword("wrong password!", "a new password")).rejects.toThrow("Wrong password");
    await core.changePassword(PASSWORD, "a new password");
    await core.lock();
    await expect(core.unlock(PASSWORD)).rejects.toThrow("Wrong password");
    const opened = await core.unlock("a new password");
    expect(opened.wallets).toHaveLength(2);
    await core.switchWallet(opened.wallets[0]!.id);
    expect(await core.revealPhrase("a new password")).toBe(phrase);
    await core.lock();
  });

  it("refuses sealed blobs moved between wallets", async () => {
    const { core, store, factory } = await setup();
    await core.create(PASSWORD, "Main", core.newPhrase());
    await core.addWallet("Two", core.newPhrase());
    await core.lock();
    const [one, two] = await store.wallets();
    await store.write({ wallets: [{ ...one!, secret: two!.secret }] });
    const other = await setup(new FakeNode(), factory);
    await expect(other.core.unlock(PASSWORD)).rejects.toThrow("damaged");
  });

  // Bug bounty (26/12/2026): any error reading the saved state started the
  // wallet from scratch, and the first save replaced the state, with the
  // reservations of payments not mined yet.
  it("leaves a saved state it cannot decrypt untouched, and reads again only when asked", async () => {
    const { core, store, factory, states } = await setup();
    const id = (await core.create(PASSWORD, "Main", core.newPhrase())).wallet!.id;
    await until(() => states.at(-1)?.sync.state === "idle");
    await core.lock();
    const saved = (await store.state(id))!;
    const broken: StateRecord = { id, state: { iv: saved.state.iv, data: saved.state.data.map((b, i) => (i === 0 ? b ^ 1 : b)) } };
    await store.write({ states: [broken] });

    const other = await setup(new FakeNode(), factory);
    const opened = await other.core.unlock(PASSWORD);
    expect(opened).toMatchObject({ phase: "damaged", wallet: null, damaged: { id, name: "Main", reason: expect.stringMatching(/cannot be decrypted/) } });
    // Nothing is read and nothing is saved over it, also after locking.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(other.node.calls).toEqual([]);
    expect((await other.store.state(id))!.state.data).toEqual(broken.state.data);
    expect((await other.core.lock()).phase).toBe("locked");
    expect((await other.core.unlock(PASSWORD)).phase).toBe("damaged");

    // The person asks: block 1 again, and the first save replaces it.
    expect((await other.core.readAgain()).phase).toBe("open");
    await until(() => other.states.at(-1)?.phase === "open" && other.states.at(-1)?.sync.state === "idle");
    expect(other.node.calls).toContain("status");
    expect((await other.store.state(id))!.state.data).not.toEqual(broken.state.data);
    await other.core.lock();
  });

  it("leaves a state this version cannot read, but reads again an older version's as before", async () => {
    expect([[1], [2], [3]].every((b) => olderStateFormat(new Uint8Array(b)))).toBe(true);
    expect([[0], [4], [5], []].some((b) => olderStateFormat(new Uint8Array(b)))).toBe(false);
    const { core, store, factory, states } = await setup();
    const id = (await core.create(PASSWORD, "Main", core.newPhrase())).wallet!.id;
    await until(() => states.at(-1)?.sync.state === "idle");
    await core.lock();
    const header = (await store.header())!;
    const key = await importKey(wasm.deriveKey(PASSWORD, header.kdf.salt, header.kdf.memoryKib, header.kdf.iterations));
    const write = async (bytes: number[]) => store.write({ states: [{ id, state: await seal(key, aad.state(id), new Uint8Array(bytes)) }] });

    // A newer format (5, the engine's of 26/12), or bytes that decrypt but are not a state: kept.
    await write([5, 1, 2, 3]);
    const newer = await setup(new FakeNode(), factory);
    const opened = await newer.core.unlock(PASSWORD);
    expect(opened.phase).toBe("damaged");
    expect(opened.damaged!.reason).toMatch(/cannot read it: it is damaged, or a newer version saved it/);
    await newer.core.lock();

    // Control: format 3 (12/11), which no version reads any more, is read again from block 1.
    await write([3, 1, 2, 3]);
    const older = await setup(new FakeNode(), factory);
    expect((await older.core.unlock(PASSWORD)).phase).toBe("open");
    await older.core.lock();
  });

  it("changes the password without dropping a state it cannot decrypt", async () => {
    const { core, store, states } = await setup();
    const first = (await core.create(PASSWORD, "Main", core.newPhrase())).wallet!.id;
    await until(() => states.at(-1)?.sync.state === "idle");
    await core.addWallet("Two", core.newPhrase());
    const saved = (await store.state(first))!;
    const broken: StateRecord = { id: first, state: { iv: saved.state.iv, data: saved.state.data.map((b, i) => (i === 0 ? b ^ 1 : b)) } };
    await store.write({ states: [broken] });
    await core.changePassword(PASSWORD, "a new password");
    expect((await store.state(first))!.state.data).toEqual(broken.state.data);
    await core.lock();
    expect((await core.unlock("a new password")).phase).toBe("open");
    expect((await core.switchWallet(first)).phase).toBe("damaged");
    await core.lock();
  }, 120_000);

  it("checks the full address a node gives for a short one", async () => {
    const node = new FakeNode();
    const { core } = await setup(node);
    await core.create(PASSWORD, "Main", core.newPhrase());
    const bob = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    const eve = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    const short = bob.shortAddress();

    await expect(core.resolve(short)).rejects.toThrow("Nobody has published");
    node.directory.set(short, eve.address());
    await expect(core.resolve(short)).rejects.toThrow("does not match");
    node.directory.set(short, bob.address());
    expect(await core.resolve(`zoka:${short}?amount=2.5`)).toEqual({ full: bob.address(), short, shown: short, idInput: short, amount: "2.5" });
    expect(await core.resolve(bob.address())).toEqual({ full: bob.address(), short, shown: short, idInput: short });
    await expect(core.resolve("zqtest2nothing")).rejects.toThrow("not a Zoka Quantic Testnet address");
    bob.free();
    eve.free();
    await core.lock();
  });

  it("reads an exchange's integrated address: its short address and its customer code", async () => {
    // The node's fixed vector (zoka-pq-pool, integrated.rs): the testnet short
    // address of test seed 2 (entropy 0x02 × 32) with customer code 42.
    const seed2 = "acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount exchange";
    const short = "zqtest22m1iDEYKpaemBFZMVj2k1SAzEV9BGL1uFXRZVABUrvAYuHQRbj";
    const integrated = "zqtesti23jYjdoHfKWvz5DDUPwYYXACN7eAWX8qdEVQRw5uAGAeCskj7rGtZtrKFb16E2";
    expect(wasm.addressKind(integrated, 2)).toBe("integrated");
    expect(wasm.integratedShort(integrated, 2)).toBe(short);
    expect(wasm.integratedTag(integrated, 2)).toBe("42");
    expect(wasm.addressKind(integrated.replace("zqtesti2", "zqi2"), 2)).toBe("");
    expect(wasm.tagMemo("42", "")).toBe("zoka-tag:42");
    expect(wasm.tagMemo("42", "order 7")).toBe("zoka-tag:42\norder 7");

    const node = new FakeNode();
    const { core } = await setup(node);
    await core.create(PASSWORD, "Main", core.newPhrase());
    const exchange = new wasm.WebWallet(seed2, 2, new Uint8Array());
    const eve = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    expect(exchange.shortAddress()).toBe(short);

    await expect(core.resolve(integrated)).rejects.toThrow("Nobody has published");
    expect(node.calls).toContain(`resolve:${short}`);
    node.directory.set(short, eve.address());
    await expect(core.resolve(integrated)).rejects.toThrow("does not match");
    node.directory.set(short, exchange.address());
    expect(await core.resolve(`zoka:${integrated}?amount=3`)).toEqual({ full: exchange.address(), short, shown: short, idInput: short, tag: "42", amount: "3" });

    // The code takes room from the note: 512 bytes in all.
    const room = 512 - "zoka-tag:42\n".length;
    await expect(core.send(exchange.address(), 1_000_000n, "x".repeat(room + 1), "42")).rejects.toThrow(`${room} bytes at most`);
    exchange.free();
    eve.free();
    await core.lock();
  });

  it("on the mainnet, shows the address as given and makes its Zoka ID with the code", async () => {
    // A mainnet build: the network is fixed when the site is built.
    vi.resetModules();
    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    try {
      const { WalletCore: MainnetCore } = await import("./wallet-core");
      // The node's fixed mainnet vector (zoka-pq-pool, integrated.rs): seed 2.
      const seed2 = "acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount exchange";
      const plain = "ZQ2ywrjCmqnKp8qSKRny1NtswTYki31scU9nqPJCKZuvzHvpP4AHbwYzSNheS9c";
      const coded = "ZQ2ywrjCmqnKp8qSKRny1NtswTYki31scU9nqPJCKZuvzHvpP4AHbwYzX6arr8v";
      const exchange = new wasm.WebWallet(seed2, 1, new Uint8Array());
      expect(exchange.shortAddress()).toBe(plain);
      expect(exchange.address().startsWith("ZQKEY")).toBe(true);

      const node = new FakeNode();
      const store = await VaultStore.open(new IDBFactory());
      const core = new MainnetCore({ wasm, api: node, store, emit: () => undefined });
      await core.init();
      node.directory.set(plain, exchange.address());
      expect(await core.resolve(coded)).toEqual({ full: exchange.address(), short: plain, shown: coded, idInput: coded, tag: "42" });
      expect(await core.resolve(plain)).toEqual({ full: exchange.address(), short: plain, shown: plain, idInput: plain });
      expect(await core.resolve(exchange.address())).toEqual({ full: exchange.address(), short: plain, shown: plain, idInput: plain });
      // A testnet address is not one of this network's.
      await expect(core.resolve("zqtest22m1iDEYKpaemBFZMVj2k1SAzEV9BGL1uFXRZVABUrvAYuHQRbj")).rejects.toThrow(
        "not a Zoka Quantic Mainnet address",
      );
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("confirms the testnet's checkpoints as before, with no genesis", async () => {
    const { wasm: recording, calls } = recordingCheckpoints();
    const node = new FakeNode();
    node.checkpointJson = fixtureText("checkpoint-testnet-v3-29505.json");
    const store = await VaultStore.open(new IDBFactory());
    const states: CoreState[] = [];
    const core = new WalletCore({ wasm: recording, api: node, store, emit: (state) => states.push(state) });
    await core.init();
    await core.create(PASSWORD, "Main", core.newPhrase());
    await until(() => calls.length > 0 && states.at(-1)?.sync.state === "idle");
    // The real checkpoint holds; the wallet has read nothing up to it yet.
    expect(calls).toEqual([{ genesis: null, held: false }]);
    expect(core.snapshot().wallet!.verified).toBe(0);
    expect(states.some((state) => state.sync.state === "offline")).toBe(false);
    await core.lock();
  });

  it("on the mainnet, confirms each checkpoint over the build's block 1 and nothing else", async () => {
    // A mainnet build, as a rehearsal makes it: its own block 1, given at
    // build time (any case, spaces around it).
    const genesis = "a1".repeat(32);
    vi.resetModules();
    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    vi.stubEnv("VITE_ZOKA_CHECKPOINT_GENESIS", ` ${genesis.toUpperCase()} `);
    try {
      const { WalletCore: MainnetCore } = await import("./wallet-core");
      const { wasm: recording, calls } = recordingCheckpoints();
      const node = new FakeNode();
      // A checkpoint with the mainnet's id, signed by the testnet's keys: the
      // ceremony's keys (24/12) are not those, so nothing holds; what
      // matters is what the page asks it to check.
      const relabeled = JSON.parse(fixtureText("checkpoint-testnet-v3-29505.json")) as { chain_id: string };
      relabeled.chain_id = "zoka-quantic-mainnet";
      node.checkpointJson = JSON.stringify(relabeled);
      const store = await VaultStore.open(new IDBFactory());
      const states: CoreState[] = [];
      const core = new MainnetCore({ wasm: recording, api: node, store, emit: (state) => states.push(state) });
      await core.init();
      await core.create(PASSWORD, "Main", core.newPhrase());
      await until(() => calls.length > 0 && states.at(-1)?.sync.state === "offline");
      // Over the build's block 1 only: never without it, never the node's
      // tip hash or anything else the server says.
      expect(calls).toEqual([{ genesis, held: "refused" }]);
      expect(states.at(-1)?.sync.error).toBeTruthy();
      expect(core.snapshot().wallet!.verified).toBe(0);
      await core.lock();
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("in a rehearsal, confirms each checkpoint over the build's block 1 and the rehearsal's keys", async () => {
    // A rehearsal's mainnet build: its own block 1 and its authority file,
    // both given at build time (test keys, never real ones).
    const genesis = "a1".repeat(32);
    const authority = fixtureText("rehearsal-authority.json");
    vi.resetModules();
    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    vi.stubEnv("VITE_ZOKA_CHECKPOINT_GENESIS", genesis);
    vi.stubGlobal("__ZOKA_CHECKPOINT_AUTHORITY__", authority);
    try {
      const { WalletCore: RehearsalCore } = await import("./wallet-core");
      const { wasm: recording, calls } = recordingCheckpoints();
      const node = new FakeNode();
      // Signed by two of the rehearsal's three keys over its block 1.
      node.checkpointJson = fixtureText("checkpoint-rehearsal-40.json");
      const store = await VaultStore.open(new IDBFactory());
      const states: CoreState[] = [];
      const core = new RehearsalCore({ wasm: recording, api: node, store, emit: (state) => states.push(state) });
      await core.init();
      await core.create(PASSWORD, "Main", core.newPhrase());
      await until(() => calls.length > 0 && states.at(-1)?.sync.state === "idle");
      // It holds; the wallet has read nothing up to it yet.
      expect(calls).toEqual([{ genesis, authority: authority.trim(), held: false }]);
      expect(states.some((state) => state.sync.state === "offline")).toBe(false);
      await core.lock();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it("says why an empty wallet cannot pay", async () => {
    const { core } = await setup();
    await core.create(PASSWORD, "Main", core.newPhrase());
    const bob = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    expect(core.quote(1_000_000n).enough).toBe(false);
    await expect(core.send(bob.address(), 1_000_000n, "")).rejects.toThrow();
    await expect(core.send(bob.shortAddress(), 1_000_000n, "")).rejects.toThrow("full address");
    await expect(core.send(bob.address(), 1_000_000n, "x".repeat(513))).rejects.toThrow("512 bytes");
    bob.free();
    await core.lock();
  });
});
