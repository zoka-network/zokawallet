// What this build of the wallet talks to and how it keeps its secrets.
//
// One site per network (docs/HOJA-MAINNET.md, D3): the network is fixed when
// the site is built. `VITE_ZOKA_NETWORK=mainnet` builds the mainnet wallet,
// which also needs `VITE_ZOKA_API`, `VITE_ZOKA_EXPLORER` and
// `VITE_ZOKA_CHECKPOINT_GENESIS` (vite.config.ts refuses the build without
// them), and in a rehearsal `ZOKA_CHECKPOINT_AUTHORITY_FILE`; anything else
// builds the testnet one.

/** Whether this build follows Zoka Quantic Mainnet. */
export const MAINNET = import.meta.env.VITE_ZOKA_NETWORK === "mainnet";

const configured = (name: "VITE_ZOKA_API" | "VITE_ZOKA_EXPLORER") =>
  ((import.meta.env[name] as string | undefined) ?? "").trim().replace(/\/+$/, "");

/** The node's public API (testnet: seed2, behind the Cloudflare tunnel). */
export const API = MAINNET ? configured("VITE_ZOKA_API") : "https://api.zokascan.cc";
export const EXPLORER = MAINNET ? configured("VITE_ZOKA_EXPLORER") : "https://zokascan.cc";
export const SITE = "https://zoka.network";
export const SOURCE = "https://github.com/zoka-network/zokawallet";
// The testnet's other public sites, in the order of zoka.network's Ecosystem menu.
export const POOL = "https://testnet-pool.zoka.network";
export const FAUCET = "https://faucet.zoka.network";
// The same networks, in the same order, as the footer of zoka.network.
export const GITHUB = "https://github.com/zoka-network";
export const X = "https://x.com/zokanetwork";
export const DISCORD = "https://discord.gg/uZRPcNb3m7";

/**
 * The block 1 the mainnet's checkpoints sign (64 hex, `VITE_ZOKA_CHECKPOINT_GENESIS`;
 * vite.config.ts refuses a mainnet build without it). Each checkpoint is
 * confirmed over it (`confirmCheckpointOnGenesis`), so one signed for a
 * rehearsal or any other chain with the same id never holds here. It comes
 * with the build, never from the node: a server that served another chain
 * could give that chain's block 1 too. Once the WebAssembly has the genesis
 * compiled in, that one counts and this changes nothing. The testnet signs no
 * genesis: null, and its checkpoints are confirmed as always.
 */
export const CHECKPOINT_GENESIS: string | null = MAINNET ? blockHash(import.meta.env.VITE_ZOKA_CHECKPOINT_GENESIS) : null;

/**
 * A rehearsal's authority file (its text), given at build time with
 * `ZOKA_CHECKPOINT_AUTHORITY_FILE` (vite.config.ts checks it): the keys a
 * rehearsal of the mainnet signs its checkpoints with, the same file the node
 * and the phone read before the genesis. With it each checkpoint is confirmed
 * over the build's block 1 and these keys (`confirmCheckpointOnRehearsal`).
 * Like the block 1 it comes with the build, never from the node. Once the
 * WebAssembly has the mainnet's genesis compiled in, it ignores the file.
 * Null on the testnet and on a mainnet build without it.
 */
export const CHECKPOINT_AUTHORITY: string | null = MAINNET ? rehearsalAuthority(__ZOKA_CHECKPOINT_AUTHORITY__) : null;

function rehearsalAuthority(text: string | null | undefined): string | null {
  const trimmed = (text ?? "").trim();
  return trimmed ? trimmed : null;
}

/** A block hash as the node writes it (64 lowercase hex), or null. */
function blockHash(value: string | undefined): string | null {
  const hash = (value ?? "").trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

/** The pool's network byte: 1 mainnet, 2 testnet. */
export const NETWORK = MAINNET ? 1 : 2;
export const NETWORK_NAME = MAINNET ? "Zoka Quantic Mainnet" : "Zoka Quantic Testnet";
/**
 * The coin's symbol: ZOKA on the mainnet, ZKA on the testnet. The same as the
 * WebAssembly's `ticker(NETWORK)` and the node's `ticker` (a test checks it).
 */
export const TICKER = MAINNET ? "ZOKA" : "ZKA";

/**
 * What the wallet calls its addresses. On the mainnet there is one address
 * (`ZQ…`, 63 characters, an exchange's customer code inside) and the long
 * form behind it is a "full payment key", shown only on request. The testnet
 * keeps its short and full addresses.
 */
export const TERMS = MAINNET
  ? { address: "address", Address: "Address", full: "full payment key", Full: "Full payment key" }
  : { address: "short address", Address: "Short address", full: "full address", Full: "Full address" };

/** 1 coin = 1,000,000 atoms. */
export const DECIMALS = 6;
export const ATOMS = 10n ** BigInt(DECIMALS);
export const MAX_SUPPLY_ATOMS = 23_000_000n * ATOMS;
/** Memo bytes a payment carries (UTF-8). */
export const MEMO_BYTES = 512;
/**
 * How many receive addresses one wallet can have, the main one included:
 * the accounts 0 to 7 of its words (the engine's `MAX_ADDRESSES`).
 */
export const MAX_ADDRESSES = 8;

/**
 * Argon2id for the key that seals the recovery words: 64 MiB and three passes,
 * well above OWASP's floor (19 MiB, two passes). About a second in a browser.
 */
export const KDF = { memoryKib: 64 * 1024, iterations: 3 } as const;
export const MIN_PASSWORD = 10;

/** Locked after this long without a click or a key. */
export const AUTO_LOCK_MINUTES = 10;
/** How often an open wallet asks the node whether there is a new block. */
export const POLL_MS = 20_000;
/** Blocks per scan page (the node's maximum). */
export const PAGE_BLOCKS = 100;
/** How often the signed checkpoint is read again. */
export const CHECKPOINT_EVERY_MS = 5 * 60_000;
/**
 * How often an open wallet notes its addresses again at the public node. A
 * full directory drops the entry nobody used for the longest time (decided on
 * 10/12); noting it again is usually just a lookup, which counts as a use.
 */
export const REPUBLISH_MS = 7 * 24 * 60 * 60_000;
