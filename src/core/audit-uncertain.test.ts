// @vitest-environment node
// Bug bounty (26/12/2026), triage #3 and #8: what the web wallet does with
// its reservation when the answer to POST /transactions is uncertain. Runs
// the real httpApi over a scripted fetch, as the browser would see the node.
// The audit showed that a retry refused for the spent notes of its own first
// upload (already mined) freed them as "refused by the network"; these are
// now its regression tests, with the audit's cases as controls.
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { loadWasm } from "../test/wasm";
import { NETWORK } from "../config";
import { httpApi } from "./api";
import { VaultStore } from "./vault";
import { WalletCore } from "./wallet-core";

const wasm = loadWasm();
const TXID = "ab".repeat(32);

type Step = () => Response | Promise<Response>;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const lost: Step = () => {
  throw new TypeError("Failed to fetch");
};

/** A node behind a proxy: reads answer normally, the payment calls follow a script. */
function scripted(posts: Step[], lookups: Step[]) {
  const log: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname;
    if (method === "POST" && path === "/transactions") {
      log.push("POST");
      const step = posts.shift();
      if (!step) throw new Error("unexpected POST");
      return step();
    }
    if (path === `/transactions/${TXID}`) {
      log.push("LOOKUP");
      const step = lookups.shift() ?? (() => json(404, { error: "not found" }));
      return step();
    }
    if (path === "/status") {
      return json(200, {
        chain_id: "zoka-quantic-testnet-v2", height: 0, hash: "00".repeat(32), tip_timestamp: 0,
        hashrate_estimate_hps: 900, target_block_secs: 120, node_version: "4.0.6", checkpoint: null,
      });
    }
    if (path === "/checkpoint") return new Response("null", { status: 200 });
    if (method === "POST" && path === "/address") return json(200, { ok: true });
    return json(404, { error: "no such page" });
  }) as typeof fetch;
  return { fetchFn, log };
}

async function walletOver(fetchFn: typeof fetch) {
  const releases: number[] = [];
  class Spy extends wasm.WebWallet {
    prove(): string {
      return JSON.stringify({ txid: TXID, fee_atoms: 200, amount_atoms: "1000000" });
    }
    lastTransaction(): Uint8Array { return new Uint8Array([1, 2, 3]); }
    release(): void { releases.push(Date.now()); super.release(); }
  }
  const store = await VaultStore.open(new IDBFactory());
  const core = new WalletCore({
    wasm: { ...wasm, WebWallet: Spy }, api: httpApi("https://node.test", fetchFn), store, emit: () => {},
  });
  await core.init();
  await core.create("correct horse battery", "audit", wasm.newPhrase());
  const other = new wasm.WebWallet(wasm.newPhrase(), NETWORK, new Uint8Array());
  const to = other.address();
  other.free();
  return { core, releases, to };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("audit #3: an uncertain answer to the payment upload", () => {
  for (const code of [500, 502, 504, 524]) {
    it(`keeps the reservation on a ${code} (control)`, async () => {
      const { fetchFn, log } = scripted([() => json(code, { error: "upstream timed out" })], []);
      const { core, releases, to } = await walletOver(fetchFn);
      const sent = await core.send(to, 1_000_000n, "");
      console.log(`AUDIT #3 ${code}: delivered=${sent.delivered} releases=${releases.length} unsent=${core.snapshot().wallet!.unsent !== null} calls=${log.join(",")}`);
      expect(sent.delivered).toBe(false);
      expect(releases.length).toBe(0);
      expect(core.snapshot().wallet!.unsent).not.toBeNull();
      await core.lock();
    });
  }

  it("keeps it when the connection breaks after the upload and the lookup does not find it (control)", async () => {
    const { fetchFn, log } = scripted([lost, lost, lost, lost, lost, lost], []);
    const { core, releases, to } = await walletOver(fetchFn);
    const sent = await core.send(to, 1_000_000n, "");
    console.log(`AUDIT #3 lost connection: delivered=${sent.delivered} releases=${releases.length} calls=${log.join(",")}`);
    expect(sent.delivered).toBe(false);
    expect(releases.length).toBe(0);
    await core.lock();
  }, 60_000);

  it("frees it when the node refuses the only upload, with nothing uncertain before (control)", async () => {
    const { fetchFn, log } = scripted([() => json(422, { error: "spent nullifier" })], []);
    const { core, releases, to } = await walletOver(fetchFn);
    await expect(core.send(to, 1_000_000n, "")).rejects.toThrow("The network refused the payment: spent nullifier");
    console.log(`AUDIT #3 refused at once: releases=${releases.length} calls=${log.join(",")}`);
    expect(releases.length).toBe(1);
    expect(log).toEqual(["POST"]);
    expect(core.snapshot().wallet!.unsent).toBeNull();
    await core.lock();
  });

  it("keeps it when the retry after a lost answer meets its own payment already mined", async () => {
    // 1st upload: the node takes it, the answer is lost. The lookup comes
    // before the node shows it (it is still being verified). By the retry it
    // was mined, so the node refuses the copy as a spent nullifier; the
    // lookup after that refusal says "confirmed".
    const { fetchFn, log } = scripted(
      [lost, lost, () => json(422, { error: "nullifier already spent" })],
      [() => json(404, { error: "not found" }), () => json(200, { txid: TXID, status: "confirmed", height: 9 })],
    );
    const { core, releases, to } = await walletOver(fetchFn);
    const sent = await core.send(to, 1_000_000n, "");
    console.log(`AUDIT #3 mined before the retry: delivered=${sent.delivered} releases=${releases.length} calls=${log.join(",")}`);
    expect(sent.delivered).toBe(true);
    expect(releases.length).toBe(0);
    expect(log).toEqual(["POST", "POST", "LOOKUP", "POST", "LOOKUP"]);
    expect(core.snapshot().wallet!.unsent).toBeNull();
    await core.lock();
  }, 60_000);

  it("keeps it, of unknown outcome, when that lookup does not find it either", async () => {
    const { fetchFn, log } = scripted([lost, lost, () => json(422, { error: "nullifier already spent" })], []);
    const { core, releases, to } = await walletOver(fetchFn);
    const sent = await core.send(to, 1_000_000n, "");
    console.log(`AUDIT #3 refused copy, not found: delivered=${sent.delivered} releases=${releases.length} calls=${log.join(",")}`);
    expect(sent.delivered).toBe(false);
    expect(releases.length).toBe(0);
    expect(core.snapshot().wallet!.unsent).toBe(TXID);
    await core.lock();
  }, 60_000);

  it("keeps it when \"Send again\" is refused because the first upload was mined (#8)", async () => {
    // A 502 from the proxy: the node may have it. Later the page sends the
    // same bytes again, and the node refuses them for their spent notes.
    const { fetchFn, log } = scripted(
      [() => json(502, { error: "bad gateway" }), () => json(422, { error: "a note of this transaction is already spent on chain" })],
      [() => json(200, { txid: TXID, status: "pending" })],
    );
    const { core, releases, to } = await walletOver(fetchFn);
    expect((await core.send(to, 1_000_000n, "")).delivered).toBe(false);
    const delivered = await core.resubmit();
    console.log(`AUDIT #8 send again after a 502: delivered=${delivered} releases=${releases.length} calls=${log.join(",")}`);
    expect(delivered).toBe(true);
    expect(releases.length).toBe(0);
    expect(log).toEqual(["POST", "POST", "LOOKUP"]);
    expect(core.snapshot().wallet!.unsent).toBeNull();
    await core.lock();
  });
});

describe("audit: locking in the middle of a payment", () => {
  it("waits for the payment being handed over, then locks", async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { fetchFn, log } = scripted([() => held.then(() => json(202, { txid: TXID, accepted: true }))], []);
    const { core, releases, to } = await walletOver(fetchFn);
    const sending = core.send(to, 1_000_000n, "");
    while (!log.includes("POST")) await sleep(10);
    let locked = false;
    const locking = core.lock().then((state) => ((locked = true), state));
    await sleep(200);
    // Before the fix the lock freed the wallet here and dropped the payment.
    expect(locked).toBe(false);
    expect(core.snapshot().phase).toBe("open");
    answer();
    const sent = await sending;
    expect(sent.delivered).toBe(true);
    expect((await locking).phase).toBe("locked");
    expect(releases.length).toBe(0);
  });

  it("locks at once when nothing is under way (control)", async () => {
    const { fetchFn } = scripted([], []);
    const { core } = await walletOver(fetchFn);
    expect((await core.lock()).phase).toBe("locked");
    expect(() => core.viewKey()).toThrow("locked");
  });
});
