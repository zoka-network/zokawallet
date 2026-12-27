// @vitest-environment node
// One tab holds the wallet open at a time (bug bounty, 26/12/2026): a second
// tab cannot unlock or overwrite the vault while the first holds it, and
// gets in once the first locks or fails to unlock.
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it, vi } from "vitest";
import { loadWasm } from "../test/wasm";
import { ApiError, type Api, type NodeStatus } from "./api";
import { browserTabLock, type TabLock } from "./tab-lock";
import { VaultStore, type StateRecord } from "./vault";
import { WalletCore } from "./wallet-core";

const wasm = loadWasm();
const PASSWORD = "correct horse battery";

function status(height: number): NodeStatus {
  return {
    chain_id: "zoka-quantic-testnet-v2",
    height,
    hash: "00".repeat(32),
    tip_timestamp: 0,
    hashrate_estimate_hps: 900,
    target_block_secs: 120,
    node_version: "4.0.6",
    checkpoint: null,
  };
}

const idleApi: Api = {
  async status() { return status(0); },
  async scan2(): Promise<Uint8Array> { throw new ApiError(404, "no such page"); },
  async checkpoint() { return "null"; },
  async resolve() { return null; },
  async transaction() { return null; },
  async submit() {},
  async publish() {},
};

function fakeLocks() {
  const held = new Set<string>();
  return {
    locks: {
      async request(name: string, options: { ifAvailable: boolean }, callback: (lock: unknown) => Promise<void> | void) {
        if (options.ifAvailable && held.has(name)) {
          await callback(null);
          return;
        }
        held.add(name);
        try {
          await callback({ name });
        } finally {
          held.delete(name);
        }
      },
    },
  };
}

function makeLockPool() {
  let holder: object | null = null;
  return () => {
    const me = {};
    return {
      async acquire() {
        if (holder && holder !== me) return false;
        holder = me;
        return true;
      },
      release() {
        if (holder === me) holder = null;
      },
    } satisfies TabLock;
  };
}

describe("browserTabLock", () => {
  it("gives the lock to one holder at a time and gives it back on release", async () => {
    vi.stubGlobal("navigator", fakeLocks());
    try {
      const a = browserTabLock("test-wallet-lock");
      const b = browserTabLock("test-wallet-lock");
      expect(await a.acquire()).toBe(true);
      expect(await a.acquire()).toBe(true);
      expect(await b.acquire()).toBe(false);
      // Releasing the tab that does not hold it does not free the other's.
      await b.release();
      expect(await b.acquire()).toBe(false);
      await a.release();
      expect(await b.acquire()).toBe(true);
      await b.release();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("works as before when Web Locks are absent", async () => {
    vi.stubGlobal("navigator", {});
    try {
      const lock = browserTabLock("test-wallet-lock");
      expect(await lock.acquire()).toBe(true);
      lock.release();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("WalletCore tab lock", () => {
  it("lets only one tab unlock the wallet at a time, and keeps it locked on damaged state", async () => {
    const pool = makeLockPool();
    const factory = new IDBFactory();
    const first = new WalletCore({ wasm, api: idleApi, store: await VaultStore.open(factory), tabLock: pool(), emit: () => {} });
    const second = new WalletCore({ wasm, api: idleApi, store: await VaultStore.open(factory), tabLock: pool(), emit: () => {} });
    await first.init();
    await second.init();

    const created = await first.create(PASSWORD, "Main", first.newPhrase());
    const id = created.wallet!.id;
    await second.init();
    await expect(second.unlock(PASSWORD)).rejects.toThrow("open in another tab");
    expect(second.snapshot().phase).toBe("locked");

    // Closing the first tab lets the second in.
    await first.lock();
    await expect(second.unlock("wrong password")).rejects.toThrow("Wrong password");
    // A failed unlock gives the lock back so another tab can open it.
    expect((await first.unlock(PASSWORD)).phase).toBe("open");
    await first.lock();

    // Corrupt the saved state: a damaged wallet still holds the lock until closed.
    const store = await VaultStore.open(factory);
    const saved = (await store.state(id))!;
    const broken: StateRecord = { id, state: { iv: saved.state.iv, data: saved.state.data.map((b, i) => (i === 0 ? b ^ 1 : b)) } };
    await store.write({ states: [broken] });
    expect((await first.unlock(PASSWORD)).phase).toBe("damaged");
    await expect(second.unlock(PASSWORD)).rejects.toThrow("open in another tab");
    await first.lock();

    // Forgetting every wallet also gives the lock back.
    await second.unlock(PASSWORD);
    await second.forgetAll();
    expect((await first.init()).phase).toBe("empty");
    await first.create(PASSWORD, "Fresh", first.newPhrase());
    await first.lock();
  });
});
