// @vitest-environment node
// Bug bounty (26/12/2026): "Cancel it" on a payment whose delivery was
// uncertain freed its notes while the node might already hold it. Now the
// button stops sending it again and the notes stay reserved until the
// payment is mined or can no longer be; this is its regression test.
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { loadWasm } from "../test/wasm";
import { NETWORK } from "../config";
import type { Api, NodeStatus } from "./api";
import { ApiError } from "./api";
import { VaultStore } from "./vault";
import { WalletCore } from "./wallet-core";

const wasm = loadWasm();

function status(height: number): NodeStatus {
  return {
    chain_id: "zoka-quantic-testnet-v2", height, hash: "00".repeat(32), tip_timestamp: 0,
    hashrate_estimate_hps: 900, target_block_secs: 120, node_version: "4.0.6", checkpoint: null,
  };
}

/** A node that takes the upload but whose answer, and the lookup after it, are lost. */
class LossyNode implements Api {
  held: Uint8Array[] = [];
  async status() { return status(0); }
  async scan2(): Promise<Uint8Array> { throw new ApiError(404, "no such page"); }
  async checkpoint() { return "null"; }
  async resolve() { return null; }
  async transaction() { return null; } // the lookup does not find it (stale, or failed)
  async submit(tx: Uint8Array) {
    this.held.push(tx); // it arrived...
    throw new TypeError("Failed to fetch"); // ...and the answer was lost
  }
  async publish() {}
}

describe("audit: cancelling a payment of unknown outcome", () => {
  it("keeps the reservation while the node may hold the payment", async () => {
    const releases: number[] = [];
    class Spy extends wasm.WebWallet {
      prove(): string {
        return JSON.stringify({ txid: "ab".repeat(32), fee_atoms: 200, amount_atoms: "1000000" });
      }
      lastTransaction(): Uint8Array { return new Uint8Array([1, 2, 3]); }
      release(): void { releases.push(Date.now()); super.release(); }
    }
    const node = new LossyNode();
    const store = await VaultStore.open(new IDBFactory());
    const core = new WalletCore({ wasm: { ...wasm, WebWallet: Spy }, api: node, store, emit: () => {} });
    await core.init();
    await core.create("correct horse battery", "audit", wasm.newPhrase());
    const other = new wasm.WebWallet(wasm.newPhrase(), NETWORK, new Uint8Array());
    const to = other.address();
    other.free();

    // Control: the node holds a copy, and the wallet cannot know it.
    const sent = await core.send(to, 1_000_000n, "");
    const afterSend = core.snapshot().wallet!;
    console.log(`AUDIT: delivered=${sent.delivered}, node holds ${node.held.length} copy, unsent=${afterSend.unsent !== null}`);
    expect(sent.delivered).toBe(false);
    expect(node.held.length).toBe(1);
    expect(afterSend.unsent).toBe("ab".repeat(32));

    await core.cancelUnsent();
    console.log(`AUDIT: release() calls after "Stop trying" = ${releases.length}; unsent now ${core.snapshot().wallet!.unsent}`);
    expect(releases.length).toBe(0);
    expect(core.snapshot().wallet!.unsent).toBeNull();
    // Nothing is sent again.
    expect(await core.resubmit()).toBe(true);
    expect(node.held.length).toBe(1);
    await core.lock();
  });

  it("will not read the chain again while a payment's delivery is unknown", async () => {
    class Spy extends wasm.WebWallet {
      prove(): string {
        return JSON.stringify({ txid: "ab".repeat(32), fee_atoms: 200, amount_atoms: "1000000" });
      }
      lastTransaction(): Uint8Array { return new Uint8Array([1, 2, 3]); }
    }
    const node = new LossyNode();
    const store = await VaultStore.open(new IDBFactory());
    const core = new WalletCore({ wasm: { ...wasm, WebWallet: Spy }, api: node, store, emit: () => {} });
    await core.init();
    await core.create("correct horse battery", "audit", wasm.newPhrase());
    const other = new wasm.WebWallet(wasm.newPhrase(), NETWORK, new Uint8Array());
    const to = other.address();
    other.free();
    expect((await core.send(to, 1_000_000n, "")).delivered).toBe(false);
    // Reading from the start would forget which notes it holds.
    await expect(core.readAgain()).rejects.toThrow("once your last payment is mined");
    expect(core.snapshot().wallet!.unsent).toBe("ab".repeat(32));
    expect(node.held.length).toBe(1);
    await core.lock();
  });
});
