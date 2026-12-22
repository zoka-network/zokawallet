/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "mainnet" builds the mainnet wallet; anything else, the testnet one. */
  readonly VITE_ZOKA_NETWORK?: string;
  /** The mainnet node's public API (required for a mainnet build). */
  readonly VITE_ZOKA_API?: string;
  /** The mainnet explorer (required for a mainnet build). */
  readonly VITE_ZOKA_EXPLORER?: string;
}

/** The version in package.json, set at build time. */
declare const __APP_VERSION__: string;
