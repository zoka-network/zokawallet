// @vitest-environment node
// The network a build follows, and what the WebAssembly says about it: the
// coin's symbol and the input of a Zoka ID (docs/ZOKA-ID.md of the node
// repository).
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureText, loadWasm } from "../test/wasm";

// The fixed vectors of zoka-pq-pool (integrated.rs, mod vector).
const MAINNET = "ZQ2ywrjCmqnKp8qSKRny1NtswTYki31scU9nqPJCKZuvzHvpP4AHbwYzSNheS9c";
const MAINNET_TAG_42 = "ZQ2ywrjCmqnKp8qSKRny1NtswTYki31scU9nqPJCKZuvzHvpP4AHbwYzX6arr8v";
const SHORT = "zqtest22m1iDEYKpaemBFZMVj2k1SAzEV9BGL1uFXRZVABUrvAYuHQRbj";
const TAG_42 = "zqtesti23jYjdoHfKWvz5DDUPwYYXACN7eAWX8qdEVQRw5uAGAeCskj7rGtZtrKFb16E2";

async function config() {
  vi.resetModules();
  return import("../config");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("network of the build", () => {
  it("is the testnet unless the build says mainnet", async () => {
    const wasm = loadWasm();
    const testnet = await config();
    expect([testnet.MAINNET, testnet.NETWORK, testnet.NETWORK_NAME]).toEqual([false, 2, "Zoka Quantic Testnet"]);
    expect(testnet.TICKER).toBe("ZKA");
    expect(testnet.TICKER).toBe(wasm.ticker(testnet.NETWORK));
    expect(testnet.API).toBe("https://api.zokascan.cc");
    expect(testnet.TERMS.address).toBe("short address");

    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test/");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    const mainnet = await config();
    expect([mainnet.MAINNET, mainnet.NETWORK, mainnet.NETWORK_NAME]).toEqual([true, 1, "Zoka Quantic Mainnet"]);
    expect(mainnet.TICKER).toBe("ZOKA");
    expect(mainnet.TICKER).toBe(wasm.ticker(mainnet.NETWORK));
    expect(mainnet.API).toBe("https://api.example.test");
    expect(mainnet.TERMS).toEqual({ address: "address", Address: "Address", full: "full payment key", Full: "Full payment key" });
  });

  it("reads mainnet addresses as one form with the code inside", () => {
    const wasm = loadWasm();
    expect(MAINNET).toHaveLength(63);
    expect(MAINNET_TAG_42).toHaveLength(63);
    expect(wasm.addressKind(MAINNET, 1)).toBe("short");
    expect(wasm.addressKind(MAINNET_TAG_42, 1)).toBe("integrated");
    expect(wasm.integratedShort(MAINNET_TAG_42, 1)).toBe(MAINNET);
    expect(wasm.integratedTag(MAINNET_TAG_42, 1)).toBe("42");
    // A testnet address is none of the mainnet's, and the other way around.
    expect(wasm.addressKind(SHORT, 1)).toBe("");
    expect(wasm.addressKind(MAINNET, 2)).toBe("");
  });

  it("gives the Zoka ID the code on the mainnet only", () => {
    const wasm = loadWasm();
    expect(wasm.zokaIdInput(MAINNET, 1)).toBe(MAINNET);
    expect(wasm.zokaIdInput(MAINNET_TAG_42, 1)).toBe(MAINNET_TAG_42);
    expect(wasm.zokaIdInput(TAG_42, 2)).toBe(SHORT);
    expect(wasm.zokaIdInput(SHORT, 2)).toBe(SHORT);
    expect(wasm.zokaIdInput("nonsense", 1)).toBe("");
  });

  it("takes the block 1 the mainnet's checkpoints sign from the build, and none on the testnet", async () => {
    const genesis = "ab".repeat(32);
    vi.stubEnv("VITE_ZOKA_CHECKPOINT_GENESIS", genesis);
    expect((await config()).CHECKPOINT_GENESIS).toBeNull();

    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    vi.stubEnv("VITE_ZOKA_CHECKPOINT_GENESIS", ` ${genesis.toUpperCase()}\n`);
    expect((await config()).CHECKPOINT_GENESIS).toBe(genesis);
    // Anything but a block hash is no genesis: then no checkpoint holds.
    for (const bad of ["", "ab".repeat(31), "zz".repeat(32), "ab".repeat(33), `0x${"ab".repeat(31)}`]) {
      vi.stubEnv("VITE_ZOKA_CHECKPOINT_GENESIS", bad);
      expect((await config()).CHECKPOINT_GENESIS).toBeNull();
    }
  });

  it("takes a rehearsal's authority from the build on the mainnet only", async () => {
    const authority = fixtureText("rehearsal-authority.json");
    vi.stubGlobal("__ZOKA_CHECKPOINT_AUTHORITY__", `\n${authority}`);
    expect((await config()).CHECKPOINT_AUTHORITY).toBeNull();

    vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
    vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
    vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
    expect((await config()).CHECKPOINT_AUTHORITY).toBe(authority.trim());
    for (const none of [null, "", "  \n"]) {
      vi.stubGlobal("__ZOKA_CHECKPOINT_AUTHORITY__", none);
      expect((await config()).CHECKPOINT_AUTHORITY).toBeNull();
    }
  });

  it("verifies a rehearsal's checkpoint over its own keys and block 1, and nothing else", () => {
    const wasm = loadWasm();
    // Test keys of a rehearsal, never real ones, and a checkpoint two of the
    // three signed over block 1 a1a1…a1 (zoka-light's write_a_rehearsal_fixture).
    const authority = fixtureText("rehearsal-authority.json");
    const signed = fixtureText("checkpoint-rehearsal-40.json");
    const genesis = "a1".repeat(32);
    const mainnet = new wasm.WebWallet(wasm.newPhrase(), 1, new Uint8Array());
    // The signatures hold; a wallet that has read nothing cannot tell more.
    expect(mainnet.confirmCheckpointOnRehearsal(signed, genesis, authority)).toBe(false);
    expect(mainnet.confirmCheckpointOnRehearsal(signed, ` ${genesis.toUpperCase()} `, authority)).toBe(false);
    // Over another block 1, changed, or without the rehearsal's keys: refused.
    expect(() => mainnet.confirmCheckpointOnRehearsal(signed, "b2".repeat(32), authority)).toThrow("signature is not valid");
    const changed = JSON.stringify({ ...JSON.parse(signed), block_hash: "00".repeat(32) });
    expect(() => mainnet.confirmCheckpointOnRehearsal(changed, genesis, authority)).toThrow("signature is not valid");
    // Without the file the ceremony's keys count (24/12), and the
    // rehearsal's are not those.
    expect(() => mainnet.confirmCheckpointOnGenesis(signed, genesis)).toThrow("signature is not valid");
    // A file for another chain, or not a file at all, lets nothing through and says why.
    const testnetFile = authority.replace("zoka-quantic-mainnet", "zoka-quantic-testnet-v3");
    for (const bad of [testnetFile, "not json", "{}"]) {
      expect(() => mainnet.confirmCheckpointOnRehearsal(signed, genesis, bad)).toThrow("authority file is not valid");
    }

    // A testnet wallet takes no mainnet checkpoint, and its own hold as
    // before with a rehearsal's file or anything else in its place.
    const testnet = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    expect(() => testnet.confirmCheckpointOnRehearsal(signed, genesis, authority)).toThrow("another chain");
    const real = fixtureText("checkpoint-testnet-v3-29505.json");
    expect(testnet.confirmCheckpointOnRehearsal(real, genesis, authority)).toBe(false);
    expect(testnet.confirmCheckpointOnRehearsal(real, "", "not json")).toBe(false);
    mainnet.free();
    testnet.free();
  });

  it("verifies a testnet checkpoint as before, with or without a block 1", () => {
    const wasm = loadWasm();
    // A real checkpoint of the v3 testnet (api.zokascan.cc, 22/12/2026).
    const real = fixtureText("checkpoint-testnet-v3-29505.json");
    const genesis = "ab".repeat(32);
    const testnet = new wasm.WebWallet(wasm.newPhrase(), 2, new Uint8Array());
    // The signature holds; a wallet that has read nothing cannot tell more.
    expect(testnet.confirmCheckpoint(real)).toBe(false);
    // The testnet signs no genesis: one given changes nothing.
    expect(testnet.confirmCheckpointOnGenesis(real, genesis)).toBe(false);
    const changed = JSON.stringify({ ...JSON.parse(real), block_hash: "00".repeat(32) });
    expect(() => testnet.confirmCheckpoint(changed)).toThrow();
    expect(() => testnet.confirmCheckpointOnGenesis(changed, genesis)).toThrow();

    // A mainnet wallet takes no testnet checkpoint. Relabeled, it does not
    // hold either: the mainnet authority has no keys before the ceremony,
    // and its checkpoints sign a block 1 the testnet's never did.
    const mainnet = new wasm.WebWallet(wasm.newPhrase(), 1, new Uint8Array());
    expect(() => mainnet.confirmCheckpointOnGenesis(real, genesis)).toThrow("another chain");
    const relabeled = JSON.stringify({ ...JSON.parse(real), chain_id: "zoka-quantic-mainnet" });
    expect(() => mainnet.confirmCheckpointOnGenesis(relabeled, genesis)).toThrow();
    expect(() => mainnet.confirmCheckpoint(relabeled)).toThrow();
    testnet.free();
    mainnet.free();
  });
});
