// @vitest-environment node
// AUDIT (local only, not for main), triage #3: what the web wallet does with
// its reservation when the answer to POST /transactions is uncertain. Runs the
// real httpApi over a scripted fetch, as the browser would see the node.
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
      core.lock();
    });
  }

  it("keeps it when the connection breaks after the upload and the lookup does not find it (control)", async () => {
    const lost: Step = () => { throw new TypeError("Failed to fetch"); };
    const { fetchFn, log } = scripted([lost, lost, lost, lost, lost, lost], []);
    const { core, releases, to } = await walletOver(fetchFn);
    const sent = await core.send(to, 1_000_000n, "");
    console.log(`AUDIT #3 lost connection: delivered=${sent.delivered} releases=${releases.length} calls=${log.join(",")}`);
    expect(sent.delivered).toBe(false);
    expect(releases.length).toBe(0);
    core.lock();
  }, 60_000);

  it("frees it when the retry after a lost answer meets its own payment already mined", async () => {
    // 1st upload: the node takes it, the answer is lost. The lookup comes
    // before the node shows it (it is still being verified). By the retry it
    // was mined, so the node refuses the copy as a spent nullifier; a lookup
    // now would say "confirmed".
    const lost: Step = () => { throw new TypeError("Failed to fetch"); };
    const { fetchFn, log } = scripted(
      [lost, lost, () => json(422, { error: "nullifier already spent" })],
      [() => json(404, { error: "not found" }), () => json(200, { txid: TXID, status: "confirmed", height: 9 })],
    );
    const { core, releases, to } = await walletOver(fetchFn);
    let message = "";
    try {
      await core.send(to, 1_000_000n, "");
    } catch (error) {
      message = (error as Error).message;
    }
    console.log(`AUDIT #3 mined before the retry: "${message}" releases=${releases.length} calls=${log.join(",")}`);
    expect(message).toMatch(/refused the payment/);
    expect(releases.length).toBe(1);
    core.lock();
  }, 60_000);
});
