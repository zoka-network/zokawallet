import { readFileSync, writeFileSync } from "node:fs";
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
 * The headers Cloudflare Pages sends for every page (public/_headers), for
 * `vite preview`: a local run meets the same Content-Security-Policy. Over
 * plain http it keeps requests on http and sends no HSTS.
 */
function pagesHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  let all = false;
  for (const line of readFileSync(new URL("./public/_headers", import.meta.url), "utf8").split("\n")) {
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
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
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
