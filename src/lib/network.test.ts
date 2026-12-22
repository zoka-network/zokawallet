// @vitest-environment node
// The network a build follows, and what the WebAssembly says about it: the
// coin's symbol and the input of a Zoka ID (docs/ZOKA-ID.md of the node
// repository).
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadWasm } from "../test/wasm";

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
});
