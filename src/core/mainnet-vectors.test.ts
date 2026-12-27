// @vitest-environment node
// The mainnet launch vectors (docs/MAINNET-VECTORES.md of the node repository):
// the same recovery words give the same ZQ… address, deposit addresses and
// Zoka IDs here as in the node, the command line, the exchanges' RPC and
// ZSilent. The phrases are BIP-39's public test vectors: never for real funds.
//
// It goes the way the page goes: the words as typed or pasted, WalletCore's
// `create` on a mainnet build (the WebAssembly checks them, the core cleans
// them and builds the wallet), the wallet's address and the Zoka ID of it.
import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { zokaId } from "../lib/zoka-id";
import { loadWasm } from "../test/wasm";
import { ApiError, type Api } from "./api";
import { VaultStore } from "./vault";

const wasm = loadWasm();
const PASSWORD = "the mainnet vectors";

interface Vector {
  phrase: string;
  fullSha256: string;
  address: string;
  id: string;
  deposits: [tag: string, address: string, id: string][];
}

const VECTORS: Vector[] = [
  {
    phrase:
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon " +
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    fullSha256: "a70874c71727b8d9bff9457e36ba33378fed2e0bcb80fa669309194d44ebd467",
    address: "ZQ2t5ZiWhNdNrvi4tNakHXe5gv4PkS5z8G6hKrUJyUX7C1hQq28fFc2szSjcuVB",
    id: "A753-AB9F-4F4B-2708-19E3",
    deposits: [
      ["1", "ZQ2t5ZiWhNdNrvi4tNakHXe5gv4PkS5z8G6hKrUJyUX7C1hQq28fFc2szfK7zob", "7B6E-AF86-4446-90B0-A382"],
      ["9007199254740993", "ZQ2t5ZiWhNdNrvi4tNakHXe5gv4PkS5z8G6hKrUJyUX7C1hQxxNfSUG9Q531Ne6", "C77F-714D-AA4B-6074-9C1E"],
      ["9223372036854775808", "ZQ2t5ZiWhNdNrvi4tNakHXe5gv4PkS5z8G6hKrUJyUX7C1jpvfMy6QErQW1Frng", "5B30-904D-5442-F6E6-5EF9"],
      ["18446744073709551615", "ZQ2t5ZiWhNdNrvi4tNakHXe5gv4PkS5z8G6hKrUJyUX7C1nF2JbGwCSppLdUCtR", "7499-0A72-74B9-11A8-CE46"],
    ],
  },
  {
    phrase:
      "letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor " +
      "acoustic avoid letter advice cage absurd amount doctor acoustic bless",
    fullSha256: "e144a7ce7f9de43e590752f9d68975ee3b4a65b059862652978b0c279d7171e6",
    address: "ZQ2Tr7ryFVfiwGgxmE12QuWjDacFPLLvpXe6wywv4DcjtKrUkLuaTegzpZnPYDF",
    id: "BB60-6679-AF37-B9BD-3F14",
    deposits: [
      ["1", "ZQ2Tr7ryFVfiwGgxmE12QuWjDacFPLLvpXe6wywv4DcjtKrUkLuaTegzpfn8vGY", "D67C-2A7A-0D45-1B1C-5D07"],
      ["9007199254740993", "ZQ2Tr7ryFVfiwGgxmE12QuWjDacFPLLvpXe6wywv4DcjtKrUtH9aeWvGECWS9Up", "59C0-25D3-E943-9251-A551"],
      ["9223372036854775808", "ZQ2Tr7ryFVfiwGgxmE12QuWjDacFPLLvpXe6wywv4DcjtKttqz8tJStyEXLnfj4", "81F2-B28A-B0FD-DFDC-7042"],
      ["18446744073709551615", "ZQ2Tr7ryFVfiwGgxmE12QuWjDacFPLLvpXe6wywv4DcjtKwJwdNC9F6weSRwZoZ", "402B-7DE1-A3E3-5FFC-03F1"],
    ],
  },
  {
    phrase: "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote",
    fullSha256: "01c518ad563d3164378939a1904cbddbdc66f8be67e9668dce2dfe37a1236ac7",
    address: "ZQ2nsmM7V2ddJbkhYNmYMV7CU7aLw6CcCwLYtarCtcJQhCBL2S8nKyR6Qc6NtLg",
    id: "4EDC-A5B2-3A15-A1ED-F090",
    deposits: [
      ["1", "ZQ2nsmM7V2ddJbkhYNmYMV7CU7aLw6CcCwLYtarCtcJQhCBL2S8nKyR6Qk2Uupr", "14B9-A5F5-ECD8-3FF6-9083"],
      ["9007199254740993", "ZQ2nsmM7V2ddJbkhYNmYMV7CU7aLw6CcCwLYtarCtcJQhCBLANNnWqeMpFy3HyH", "A396-C303-FA76-6686-C560"],
      ["9223372036854775808", "ZQ2nsmM7V2ddJbkhYNmYMV7CU7aLw6CcCwLYtarCtcJQhCDk85N6Amd4peVfm1Y", "20E5-D7A8-2DA0-C4C2-8198"],
      ["18446744073709551615", "ZQ2nsmM7V2ddJbkhYNmYMV7CU7aLw6CcCwLYtarCtcJQhCGADibQ1Zq3EUwqyy5", "648B-2FAC-C80E-20BD-994F"],
    ],
  },
];

/** The same words, typed or pasted in the ways people do. */
function typed(phrase: string): [string, string][] {
  const words = phrase.split(" ");
  const rows = Array.from({ length: 8 }, (_, i) => words.slice(i * 3, i * 3 + 3).join(" "));
  const capital = (word: string) => word[0]!.toUpperCase() + word.slice(1);
  return [
    ["as written", phrase],
    ["first word capitalized", capital(phrase)],
    ["ALL CAPS", phrase.toUpperCase()],
    ["double spaces", phrase.replaceAll(" ", "  ")],
    ["spaces before and after", `   ${phrase}  `],
    ["line breaks", words.join("\n")],
    ["CRLF, three words a line", `${rows.join("\r\n")}\r\n`],
    ["tabs", words.join("\t")],
    ["mixed", ` \t${rows.map((row) => row.split(" ").map(capital).join("\t ")).join("\n")} \n`],
    ["no-break spaces", words.join(" ")],
  ];
}

/** Words that must be refused: a bad checksum (checked against the BIP-39 list), one too few, one not in the list. */
function wrong(phrase: string): [string, string][] {
  const words = phrase.split(" ");
  const swapped = [...words.slice(0, -1), words.at(-1) === "abandon" ? "zoo" : "abandon"].join(" ");
  return [
    ["bad checksum", swapped],
    ["bad checksum, ALL CAPS", swapped.toUpperCase()],
    ["23 words", words.slice(0, -1).join(" ")],
    ["a word not in the list", `${words.slice(0, -1).join(" ")} ${words.at(-1)}s`],
  ];
}

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A node with no chain yet: the wallet opens and waits. */
const noChain: Api = {
  status: () => Promise.reject(new ApiError(503, "no chain yet")),
  scan2: () => Promise.reject(new ApiError(503, "no chain yet")),
  checkpoint: () => Promise.reject(new ApiError(503, "no chain yet")),
  resolve: () => Promise.resolve(null),
  transaction: () => Promise.resolve(null),
  submit: () => Promise.reject(new ApiError(503, "no chain yet")),
  publish: () => Promise.resolve(),
};

/** WalletCore as a mainnet build has it (VITE_ZOKA_NETWORK=mainnet). */
async function mainnetCore() {
  vi.resetModules();
  vi.stubEnv("VITE_ZOKA_NETWORK", "mainnet");
  vi.stubEnv("VITE_ZOKA_API", "https://api.example.test");
  vi.stubEnv("VITE_ZOKA_EXPLORER", "https://scan.example.test");
  const { NETWORK } = await import("../config");
  expect(NETWORK).toBe(1);
  const { WalletCore } = await import("./wallet-core");
  return async () => {
    const store = await VaultStore.open(new IDBFactory());
    const core = new WalletCore({ wasm, api: noChain, store, emit: () => {} });
    await core.init();
    return core;
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the mainnet launch vectors", () => {
  it("restore the same ZQ address from the words however they are written", async () => {
    const fresh = await mainnetCore();
    for (const vector of VECTORS) {
      for (const [how, text] of typed(vector.phrase)) {
        expect(wasm.validPhrase(text), how).toBe(true);
        // The WebAssembly on its own.
        const alone = new wasm.WebWallet(text, 1, new Uint8Array());
        expect(alone.shortAddress(), how).toBe(vector.address);
        expect(await sha256(alone.address()), how).toBe(vector.fullSha256);
        alone.free();
        // The page's way: create the wallet in a mainnet build.
        const core = await fresh();
        const state = await core.create(PASSWORD, "Main", text);
        expect(state.wallet?.short, how).toBe(vector.address);
        expect(await sha256(state.wallet!.address), how).toBe(vector.fullSha256);
        expect(await core.revealPhrase(PASSWORD), how).toBe(vector.phrase);
        await core.lock();
      }
      for (const [how, text] of wrong(vector.phrase)) {
        expect(wasm.validPhrase(text), how).toBe(false);
        expect(() => new wasm.WebWallet(text, 1, new Uint8Array()), how).toThrow();
        await expect((await fresh()).create(PASSWORD, "Main", text), how).rejects.toThrow("24 valid recovery words");
      }
    }
    // Argon2 of 64 MiB for each of the 30 wallets.
  }, 600_000);

  it("read the deposit addresses and give the same Zoka IDs", async () => {
    for (const vector of VECTORS) {
      expect(wasm.addressKind(vector.address, 1)).toBe("short");
      expect((await zokaId(wasm.zokaIdInput(vector.address, 1)))?.code).toBe(vector.id);
      for (const [tag, address, id] of vector.deposits) {
        expect(wasm.addressKind(address, 1)).toBe("integrated");
        expect(wasm.integratedShort(address, 1)).toBe(vector.address);
        // The code stays text: 2^53 + 1 would lose its last digit as a number.
        expect(wasm.integratedTag(address, 1)).toBe(tag);
        expect((await zokaId(wasm.zokaIdInput(address, 1)))?.code).toBe(id);
        // One character changed is not an address.
        const broken = address.slice(0, -1) + (address.endsWith("A") ? "B" : "A");
        expect(wasm.addressKind(broken, 1)).toBe("");
      }
    }
  });
});
