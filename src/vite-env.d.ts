/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "mainnet" builds the mainnet wallet; anything else, the testnet one. */
  readonly VITE_ZOKA_NETWORK?: string;
  /** The mainnet node's public API (required for a mainnet build). */
  readonly VITE_ZOKA_API?: string;
  /** The mainnet explorer (required for a mainnet build). */
  readonly VITE_ZOKA_EXPLORER?: string;
  /**
   * The hash of the mainnet's block 1, which its checkpoints sign (required
   * for a mainnet build; a rehearsal gives its own block 1).
   */
  readonly VITE_ZOKA_CHECKPOINT_GENESIS?: string;
}

/** The version in package.json, set at build time. */
declare const __APP_VERSION__: string;

/**
 * A rehearsal's authority file (its text), from ZOKA_CHECKPOINT_AUTHORITY_FILE
 * at build time (vite.config.ts), or null.
 */
declare const __ZOKA_CHECKPOINT_AUTHORITY__: string | null;
