import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadEnv, type Plugin } from "vite";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

/** The testnet node's API: the one origin public/_headers lets the page reach. */
const TESTNET_API = "https://api.zokascan.cc";

/**
 * A mainnet build (VITE_ZOKA_NETWORK=mainnet) needs its own API and explorer,
 * given at build time: there is no default to fall back to, so a forgotten
 * variable stops the build instead of shipping a wallet pointed at the
 * testnet. It also needs the hash of the block 1 its checkpoints sign
 * (VITE_ZOKA_CHECKPOINT_GENESIS). Its _headers let the page reach that API
 * instead of the testnet's.
 */
function network(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), "VITE_ZOKA_");
  const mainnet = env.VITE_ZOKA_NETWORK === "mainnet";
  const api = (env.VITE_ZOKA_API ?? "").trim().replace(/\/+$/, "");
  return {
    name: "zoka-network",
    apply: "build",
    configResolved() {
      if (!mainnet) return;
      const required: [string, string][] = [["VITE_ZOKA_API", api], ["VITE_ZOKA_EXPLORER", env.VITE_ZOKA_EXPLORER ?? ""]];
      for (const [name, value] of required) {
        if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/.*)?$/i.test(value.trim())) {
          throw new Error(`A mainnet build needs ${name}=https://… (got "${value}")`);
        }
      }
      // The block 1 its checkpoints sign: a rehearsal's own, or the
      // mainnet's once it is fixed. Without it no checkpoint would hold.
      const genesis = (env.VITE_ZOKA_CHECKPOINT_GENESIS ?? "").trim();
      if (!/^[0-9a-f]{64}$/i.test(genesis)) {
        throw new Error(`A mainnet build needs VITE_ZOKA_CHECKPOINT_GENESIS=<the 64-hex hash of block 1> (got "${genesis}")`);
      }
    },
    writeBundle(options) {
      if (!mainnet || !options.dir) return;
      const file = `${options.dir}/_headers`;
      const headers = readFileSync(file, "utf8");
      if (!headers.includes(TESTNET_API)) throw new Error("public/_headers no longer names the testnet API");
      writeFileSync(file, headers.split(TESTNET_API).join(new URL(api).origin));
    },
  };
}

/**
 * A rehearsal's authority file, from ZOKA_CHECKPOINT_AUTHORITY_FILE (the same
 * variable the node and the phone read): the keys a rehearsal of the mainnet
 * signs its checkpoints with, before the genesis. Only a mainnet build takes
 * it; a testnet build with it stops. It is checked as the node reads it
 * (`AuthorityFile`: schema, chain, no unknown fields, the length of each key,
 * the threshold, the rotations) and reaches the page as text
 * (`__ZOKA_CHECKPOINT_AUTHORITY__`, see src/config.ts). The variable has no
 * VITE_ prefix, so the file's path never lands in the page. Once the
 * WebAssembly has the mainnet's genesis compiled in, it ignores the file.
 */
function rehearsalAuthority(mode: string): string | null {
  const env = loadEnv(mode, process.cwd(), ["VITE_ZOKA_NETWORK", "ZOKA_CHECKPOINT_AUTHORITY_FILE"]);
  const path = (env.ZOKA_CHECKPOINT_AUTHORITY_FILE ?? "").trim();
  if (!path) return null;
  function fail(why: string): never {
    throw new Error(`ZOKA_CHECKPOINT_AUTHORITY_FILE (${path}): ${why}`);
  }
  function object(value: unknown, where: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) fail(`${where} is not an object`);
    return value as Record<string, unknown>;
  }
  function fields(value: Record<string, unknown>, allowed: string[], where: string) {
    const unknown = Object.keys(value).filter((name) => !allowed.includes(name));
    if (unknown.length > 0) fail(`${where}: unknown fields ${unknown.join(", ")}`);
  }
  function keySet(value: Record<string, unknown>, where: string) {
    const keys = value.keys;
    if (!Array.isArray(keys) || keys.length === 0) fail(`${where}: no keys`);
    keys.forEach((item: unknown, index: number) => {
      const key = object(item, `${where}, key ${index}`);
      fields(key, ["label", "ed25519", "mldsa65"], `${where}, key ${index}`);
      if (typeof key.label !== "string") fail(`${where}, key ${index}: no label`);
      if (typeof key.ed25519 !== "string" || !/^[0-9a-f]{64}$/i.test(key.ed25519)) {
        fail(`${where}, key ${index}: ed25519 must be 64 hex`);
      }
      if (typeof key.mldsa65 !== "string" || !/^[0-9a-f]{3904}$/i.test(key.mldsa65)) {
        fail(`${where}, key ${index}: mldsa65 must be 3904 hex`);
      }
    });
    const threshold = value.threshold;
    if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 1 || threshold > keys.length) {
      fail(`${where}: threshold ${String(threshold)} with ${keys.length} keys`);
    }
  }
  if (env.VITE_ZOKA_NETWORK !== "mainnet") fail("only a mainnet build takes a rehearsal's authority");
  let text: string;
  let root: unknown;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    fail(`cannot read it (${(error as Error).message})`);
  }
  try {
    root = JSON.parse(text);
  } catch (error) {
    fail(`not JSON (${(error as Error).message})`);
  }
  const file = object(root, "the file");
  fields(file, ["schema", "chain_id", "threshold", "keys", "rotations", "notes"], "the file");
  if (file.schema !== "zoka-quantic-checkpoint-authority-v1") fail("schema must be zoka-quantic-checkpoint-authority-v1");
  if (file.chain_id !== "zoka-quantic-mainnet") fail("chain_id must be zoka-quantic-mainnet");
  keySet(file, "the file");
  const rotations = file.rotations ?? [];
  if (!Array.isArray(rotations)) fail("rotations must be a list");
  rotations.forEach((item: unknown, index: number) => {
    const rotation = object(item, `rotation ${index}`);
    fields(rotation, ["from_height", "threshold", "keys", "note"], `rotation ${index}`);
    if (typeof rotation.from_height !== "number" || !Number.isInteger(rotation.from_height)) {
      fail(`rotation ${index}: from_height must be a number`);
    }
    keySet(rotation, `rotation ${index}`);
  });
  return text;
}

/**
 * The headers Cloudflare Pages sends for every page, for `vite preview`: a
 * local run meets the same Content-Security-Policy. They come from the build
 * being previewed (dist/_headers), not from public/_headers: a mainnet build
 * rewrites its own to reach its API, and with the testnet's the page could
 * reach nothing and stayed "Offline". Over plain http it keeps requests on
 * http and sends no HSTS.
 */
function pagesHeaders(): Record<string, string> {
  const built = new URL("./dist/_headers", import.meta.url);
  const source = existsSync(built) ? built : new URL("./public/_headers", import.meta.url);
  const headers: Record<string, string> = {};
  let all = false;
  for (const line of readFileSync(source, "utf8").split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      all = line.trim() === "/*";
      continue;
    }
    const at = line.indexOf(":");
    if (all && at > 0) headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const csp = headers["Content-Security-Policy"];
  if (csp) headers["Content-Security-Policy"] = csp.replace(/;\s*upgrade-insecure-requests/, "");
  delete headers["Strict-Transport-Security"];
  return headers;
}

// The wallet is a static site: everything it runs ships in dist/, and the only
// other origin it talks to is the node's public API (see public/_headers).
export default defineConfig(({ mode }) => ({
  plugins: [react(), network(mode)],
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __ZOKA_CHECKPOINT_AUTHORITY__: JSON.stringify(rehearsalAuthority(mode)),
  },
  build: {
    target: "es2022",
    sourcemap: false,
    // The WebAssembly and the fonts stay files of their own: nothing is
    // inlined as a data: URL, which the Content-Security-Policy refuses.
    assetsInlineLimit: 0,
  },
  worker: { format: "es" },
  server: { port: 8090 },
  preview: { port: 8091, headers: pagesHeaders() },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    testTimeout: 60_000,
  },
}));
