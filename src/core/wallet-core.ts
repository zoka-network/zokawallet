// The wallet itself, as it runs in the Worker. The recovery words live here
// and in the WebAssembly; the page only sees what it shows.
//
// Every step that waits (the network, the storage) is followed by a check of
// `generation`: locking or switching wallets bumps it, so a sync that was
// waiting for a page never touches the wallet that replaced it.

import type * as WasmModule from "../wasm/zoka_pq_wallet_wasm.js";
import {
  CHECKPOINT_AUTHORITY,
  CHECKPOINT_EVERY_MS,
  CHECKPOINT_GENESIS,
  KDF,
  MAINNET,
  MAX_ADDRESSES,
  MEMO_BYTES,
  MIN_PASSWORD,
  NETWORK,
  NETWORK_NAME,
  PAGE_BLOCKS,
  POLL_MS,
  REPUBLISH_MS,
  TERMS,
} from "../config";
import { memoBytes, tagNoteBytes } from "../lib/amount";
import { parsePaymentText } from "../lib/payment";
import { ApiError, heldByNode, type Api } from "./api";
import type { TabLock } from "./tab-lock";
import {
  aad,
  importKey,
  randomBytes,
  randomId,
  seal,
  sealCheck,
  sealSecret,
  unseal,
  unsealSecret,
  verifyCheck,
  type KdfParams,
  type StateRecord,
  type VaultStore,
  type WalletRecord,
  type WalletSecret,
} from "./vault";

export type Wasm = Pick<
  typeof WasmModule,
  | "WebWallet"
  | "newPhrase"
  | "validPhrase"
  | "addressKind"
  | "matchesShort"
  | "shortOf"
  | "integratedShort"
  | "integratedTag"
  | "zokaIdInput"
  | "tagMemo"
  | "deriveKey"
  | "qrMatrix"
>;
type WebWallet = WasmModule.WebWallet;

export interface Movement {
  txid: string;
  height: number;
  timestamp: number;
  kind: "received" | "sent" | "mined";
  amount_atoms: number;
  fee_atoms: number;
  memo: string;
  confirmations: number;
}

export interface OpenWallet {
  id: string;
  name: string;
  address: string;
  short: string;
  /** Its short address resolves for payers. */
  published: boolean;
  /** Finding the address stamp or handing the record to the node. */
  publishing: boolean;
  height: number;
  tip: number;
  /** The last block a signed checkpoint confirmed (0: none yet). */
  verified: number;
  inSync: boolean;
  spendable: number;
  immature: number;
  reserved: number;
  maxSendable: number;
  maxSendableAll?: number;
  maxSendableAllTxs?: number;
  maxSendableAllFee?: number;
  spendableNotes?: number;
  pending: { txid: string; expiry: number } | null;
  /**
   * A payment proved here whose delivery the network has not confirmed: it
   * may have arrived. Its notes stay reserved until it is mined or, if it
   * never arrived, until it can no longer be (`pending.expiry`).
   */
  unsent: string | null;
  /** The other receive addresses of this wallet (point 4 of the 10/11 review). */
  extra: ExtraAddress[];
  /** Up to eight addresses, the main one included. */
  canAddAddress: boolean;
  history: Movement[];
}

/** A receive address besides the main one: whoever pays it cannot tell it is this wallet. */
export interface ExtraAddress {
  index: number;
  full: string;
  short: string;
  /** Its short address resolves for payers. */
  published: boolean;
}

export { MAX_ADDRESSES };

export interface CoreState {
  /** "damaged": unlocked, but the chosen wallet's saved state cannot be read (see `damaged`). */
  phase: "loading" | "empty" | "locked" | "open" | "damaged";
  wallets: { id: string; name: string }[];
  wallet: OpenWallet | null;
  /** The wallet whose saved state cannot be read, and why: it waits for `readAgain`. */
  damaged: { id: string; name: string; reason: string } | null;
  sync: { state: "idle" | "syncing" | "offline"; error?: string };
  network: { height: number; hashrate: number; checkpoint: number; targetSecs: number; seen: number } | null;
  busy: null | "unlocking" | "creating" | "proving" | "sending";
  sendProgress?: { step: number; total: number; phase: "proving" | "sending" } | null;
}

export interface Recipient {
  full: string;
  short: string;
  /**
   * The address to show the payer: the short one on the testnet; on the
   * mainnet, the one they gave (an exchange's with its customer code inside).
   */
  shown: string;
  /** What the recipient's Zoka ID is made from (the WebAssembly's `zokaIdInput`). */
  idInput: string;
  amount?: string;
  /**
   * The customer code of an exchange's integrated address, in decimal: the
   * payment carries it in its encrypted note so the exchange knows whose it is.
   */
  tag?: string;
}


export interface Quote {
  enough: boolean;
  fee_atoms?: number;
  inputs?: number;
  transactions?: number;
  tx_fees_atoms?: number[];
  per_tx_limit_atoms?: number;
  max_sendable_all_atoms?: number;
  max_sendable_all_txs?: number;
  spendable_notes?: number;
  note?: string;
  reason?: string;
}

export interface Sent {
  txid: string;
  txids?: string[];
  transactions?: number;
  amount_atoms: number;
  fee_atoms: number;
  expiry: number;
  /** False: proved, but the network did not confirm receiving it (it may have). */
  delivered: boolean;
}

export interface CoreDeps {
  wasm: Wasm;
  api: Api;
  store: VaultStore;
  emit: (state: CoreState) => void;
  now?: () => number;
  /** Keeps one tab writing to the vault at a time; omitted in unit tests. */
  tabLock?: TabLock;
}

export class CoreError extends Error {}

interface ActiveWallet {
  id: string;
  order: number;
  secret: WalletSecret;
}

/** A saved state that exists but cannot be read, and why. */
interface Unreadable {
  unreadable: string;
}

const UNDECRYPTABLE = "It cannot be decrypted: this browser's storage changed or damaged it.";
const UNDECODABLE = "This version of the wallet cannot read it: it is damaged, or a newer version saved it.";
const OTHER_TAB = "The wallet is open in another tab of this browser: lock or close that tab first";
const NO_TAB_LOCK: TabLock = { acquire: async () => true, release() {} };

/**
 * Whether a saved state the WebAssembly refused is one an older version
 * wrote, in a format the wallet no longer reads: format 3 (12/11), or from
 * before the format byte, when a state began with its network (1 to 3).
 * The same rule as the engine's `LightWallet::older_format`. Such a state
 * is read again from the chain; any other must not be taken for an empty
 * one, since it may hold payments not mined yet.
 */
export function olderStateFormat(state: Uint8Array): boolean {
  const first = state[0];
  return first !== undefined && first >= 1 && first <= 3;
}

const normalize = (phrase: string) => phrase.trim().toLowerCase().split(/\s+/).join(" ");

interface WalletStatusJson {
  height: number;
  tip: number;
  in_sync: boolean;
  spendable_atoms: number;
  immature_atoms: number;
  reserved_atoms: number;
  max_sendable_atoms: number;
  max_sendable_all_atoms?: number;
  max_sendable_all_txs?: number;
  max_sendable_all_fee_atoms?: number;
  spendable_notes?: number;
  verified: number;
  pending: { txid: string; expiry: number } | null;
  history: Movement[];
}

export class WalletCore {
  private readonly wasm: Wasm;
  private readonly api: Api;
  private readonly store: VaultStore;
  private readonly emitState: (state: CoreState) => void;
  private readonly now: () => number;
  private readonly tabLock: TabLock;

  private phase: CoreState["phase"] = "loading";
  private busy: CoreState["busy"] = null;
  private sendProgress: CoreState["sendProgress"] = null;
  private sync: CoreState["sync"] = { state: "idle" };
  private network: CoreState["network"] = null;

  private key: CryptoKey | null = null;
  private names: { id: string; name: string; order: number }[] = [];
  private active: ActiveWallet | null = null;
  private wallet: WebWallet | null = null;
  private damaged: CoreState["damaged"] = null;
  private address = { full: "", short: "" };
  private extra: { index: number; full: string; short: string }[] = [];
  /**
   * The payment proved here and not confirmed delivered. `uncertain`: an
   * upload of it may have reached the node, so a refusal of a later copy
   * proves nothing about it.
   */
  private unsent: { txid: string; bytes: Uint8Array; uncertain: boolean } | null = null;
  private record: string | null = null;
  private publishing = false;
  /** After a failed publication, the next try waits (1, 2, 4… 15 minutes). */
  private publishAfter = 0;
  private publishFailures = 0;

  private generation = 0;
  private controller = new AbortController();
  private wake: (() => void) | null = null;
  private lastCheckpoint = 0;
  /** What the last save held (height, checkpoint, pending), and its height. */
  private savedMark = "";
  private savedAt = -1;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: CoreDeps) {
    this.wasm = deps.wasm;
    this.api = deps.api;
    this.store = deps.store;
    this.emitState = deps.emit;
    this.now = deps.now ?? Date.now;
    this.tabLock = deps.tabLock ?? NO_TAB_LOCK;
  }

  // ---- what the page reads ------------------------------------------------

  snapshot(): CoreState {
    return {
      phase: this.phase,
      wallets: this.names.map(({ id, name }) => ({ id, name })),
      wallet: this.openWallet(),
      damaged: this.damaged,
      sync: this.sync,
      network: this.network,
      busy: this.busy,
      sendProgress: this.sendProgress,
    };
  }

  private openWallet(): OpenWallet | null {
    if (!this.wallet || !this.active) return null;
    const status = JSON.parse(this.wallet.status()) as WalletStatusJson;
    return {
      id: this.active.id,
      name: this.active.secret.name,
      address: this.address.full,
      short: this.address.short,
      published: this.active.secret.published,
      publishing: this.publishing,
      height: status.height,
      // The tip is the node's latest status; a page may name a block newer still.
      tip: Math.max(this.network?.height ?? status.tip, status.height),
      verified: status.verified,
      inSync: status.height >= (this.network?.height ?? status.tip),
      spendable: status.spendable_atoms,
      immature: status.immature_atoms,
      reserved: status.reserved_atoms,
      maxSendable: status.max_sendable_atoms,
      ...(status.max_sendable_all_atoms !== undefined ? { maxSendableAll: status.max_sendable_all_atoms } : {}),
      ...(status.max_sendable_all_txs !== undefined ? { maxSendableAllTxs: status.max_sendable_all_txs } : {}),
      ...(status.max_sendable_all_fee_atoms !== undefined ? { maxSendableAllFee: status.max_sendable_all_fee_atoms } : {}),
      ...(status.spendable_notes !== undefined ? { spendableNotes: status.spendable_notes } : {}),
      pending: status.pending,
      unsent: this.unsent?.txid ?? null,
      extra: this.extra.map((a) => ({ ...a, published: (this.active!.secret.publishedExtra ?? []).includes(a.index) })),
      canAddAddress: this.extra.length + 1 < MAX_ADDRESSES,
      history: status.history,
    };
  }

  private emit(): void {
    this.emitState(this.snapshot());
  }

  private exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private requireOpen(): { wallet: WebWallet; active: ActiveWallet; key: CryptoKey } {
    if (!this.wallet || !this.active || !this.key) throw new CoreError("The wallet is locked");
    return { wallet: this.wallet, active: this.active, key: this.key };
  }

  /** The key and the wallet chosen: open, or with a saved state it cannot read. */
  private requireUnlocked(): { active: ActiveWallet; key: CryptoKey } {
    if (!this.active || !this.key) throw new CoreError("The wallet is locked");
    return { active: this.active, key: this.key };
  }

  /** What this browser saved of wallet `id`: nothing, its bytes, or why they cannot be read. */
  private async savedState(key: CryptoKey, id: string): Promise<Uint8Array | Unreadable | null> {
    const record = await this.store.state(id);
    if (!record) return null;
    try {
      return await unseal(key, aad.state(id), record.state);
    } catch {
      return { unreadable: UNDECRYPTABLE };
    }
  }

  // ---- opening and closing ------------------------------------------------

  async init(): Promise<CoreState> {
    const header = await this.store.header();
    this.phase = header ? "locked" : "empty";
    this.emit();
    return this.snapshot();
  }

  newPhrase(): string {
    return this.wasm.newPhrase();
  }

  validPhrase(phrase: string): boolean {
    return this.wasm.validPhrase(phrase);
  }

  private async deriveKey(password: string, kdf: KdfParams): Promise<CryptoKey> {
    return importKey(this.wasm.deriveKey(password, kdf.salt, kdf.memoryKib, kdf.iterations));
  }

  /**
   * The first wallet of this browser, and the password that seals it.
   * `addresses`: how many receive addresses the words already gave out (a
   * restored wallet), all read from block 1.
   */
  create(password: string, name: string, phrase: string, addresses = 1): Promise<CoreState> {
    return this.exclusive(async () => {
      if (await this.store.header()) throw new CoreError("This browser already has wallets: unlock them first");
      if (password.length < MIN_PASSWORD) throw new CoreError(`Use a password of ${MIN_PASSWORD} characters or more`);
      if (!this.wasm.validPhrase(phrase)) throw new CoreError("Those are not 24 valid recovery words");
      checkAddresses(addresses);
      if (!(await this.tabLock.acquire())) throw new CoreError(OTHER_TAB);
      let opened = false;
      this.busy = "creating";
      this.emit();
      try {
        const kdf: KdfParams = { memoryKib: KDF.memoryKib, iterations: KDF.iterations, salt: randomBytes(16) };
        const key = await this.deriveKey(password, kdf);
        const id = randomId();
        const secret: WalletSecret = { name: cleanName(name), phrase: normalize(phrase), created: this.now(), published: false, addresses };
        const record: WalletRecord = { id, order: 0, secret: await sealSecret(key, id, secret) };
        await this.store.write({
          header: { version: 1, kdf, check: await sealCheck(key), created: this.now() },
          wallets: [record],
          active: id,
        });
        this.key = key;
        this.names = [{ id, name: secret.name, order: 0 }];
        this.open(record, secret, null);
        opened = true;
      } finally {
        if (!opened && !this.key) await this.tabLock.release();
        // Also after a failure: the page leaves its "working" screen.
        this.busy = null;
        this.emit();
      }
      return this.snapshot();
    });
  }

  unlock(password: string): Promise<CoreState> {
    return this.exclusive(async () => {
      const header = await this.store.header();
      if (!header) throw new CoreError("This browser has no wallet");
      if (!(await this.tabLock.acquire())) throw new CoreError(OTHER_TAB);
      let opened = false;
      this.busy = "unlocking";
      this.emit();
      try {
        const key = await this.deriveKey(password, header.kdf);
        if (!(await verifyCheck(key, header.check))) throw new CoreError("Wrong password");
        const records = await this.store.wallets();
        if (records.length === 0) throw new CoreError("This browser's copy of the wallet is damaged");
        const names = [];
        for (const record of records) {
          names.push({ id: record.id, name: (await unsealSecret(key, record)).name, order: record.order });
        }
        const wanted = await this.store.active();
        const record = records.find((r) => r.id === wanted) ?? records[0]!;
        const secret = await unsealSecret(key, record);
        const state = await this.savedState(key, record.id);
        this.key = key;
        this.names = names;
        this.open(record, secret, state);
        opened = true;
      } finally {
        if (!opened && !this.key) await this.tabLock.release();
        this.busy = null;
        this.emit();
      }
      return this.snapshot();
    });
  }

  /**
   * Builds the WebAssembly wallet and starts following the chain. A saved
   * state that cannot be read is not taken for an empty one (bug bounty,
   * 26/12/2026): it may hold the reservations of payments not mined yet,
   * and the first save would have replaced it. Only a state of a known older
   * format is read again from the chain as before; any other leaves the
   * wallet "damaged", untouched, until the person chooses `readAgain`.
   */
  private open(record: Pick<WalletRecord, "id" | "order">, secret: WalletSecret, state: Uint8Array | Unreadable | null): void {
    this.close();
    this.active = { id: record.id, order: record.order, secret };
    let problem = state && !(state instanceof Uint8Array) ? state.unreadable : null;
    let read: Uint8Array | null = null;
    let wallet: WebWallet | null = null;
    if (state instanceof Uint8Array) {
      try {
        wallet = new this.wasm.WebWallet(secret.phrase, NETWORK, state);
        read = state;
      } catch {
        // An older version's format: read the chain again, as before.
        if (!olderStateFormat(state)) problem = UNDECODABLE;
      }
    }
    if (problem) {
      this.phase = "damaged";
      this.damaged = { id: record.id, name: secret.name, reason: problem };
      return;
    }
    wallet ??= new this.wasm.WebWallet(secret.phrase, NETWORK, new Uint8Array());
    this.wallet = wallet;
    // The addresses it had, before reading anything: a state read again
    // from scratch still finds what came to each.
    const want = Math.min(Math.max(secret.addresses ?? 1, 1), MAX_ADDRESSES);
    while (wallet.addresses() < want) wallet.addAddress();
    this.address = { full: wallet.address(), short: wallet.shortAddress() };
    this.extra = [];
    for (let index = 1; index < wallet.addresses(); index++) {
      this.extra.push({ index, full: wallet.addressAt(index), short: wallet.shortAddressAt(index) });
    }
    this.savedMark = "";
    this.savedAt = read ? wallet.next() - 1 : -1;
    this.phase = "open";
    this.sync = { state: "syncing" };
    void this.follow(this.generation);
    for (const { index } of this.extra) {
      if (!(secret.publishedExtra ?? []).includes(index)) void this.publishExtra(this.generation, index);
    }
  }

  /** Stops the sync and frees the WebAssembly wallet. */
  private close(): void {
    this.generation++;
    this.controller.abort(new DOMException("The wallet was closed", "AbortError"));
    this.controller = new AbortController();
    this.wake?.();
    this.wake = null;
    this.wallet?.free();
    this.wallet = null;
    this.active = null;
    this.damaged = null;
    this.address = { full: "", short: "" };
    this.extra = [];
    this.unsent = null;
    this.record = null;
    this.publishing = false;
    this.publishAfter = 0;
    this.publishFailures = 0;
    this.lastCheckpoint = 0;
    this.sync = { state: "idle" };
  }

  /**
   * Closes every wallet and forgets the key. In turn with the other jobs
   * (bug bounty, 26/12/2026): a lock in the middle of a payment freed the
   * WebAssembly wallet and dropped the payment under it, and a payment whose
   * hand-over it interrupted was then reported as delivered.
   */
  lock(): Promise<CoreState> {
    return this.exclusive(async () => {
      this.close();
      this.key = null;
      this.names = [];
      await this.tabLock.release();
      if (this.phase === "open" || this.phase === "damaged") this.phase = "locked";
      this.emit();
      return this.snapshot();
    });
  }

  /**
   * Reads the chain again from block 1 for the wallet chosen, with all its
   * addresses: what the person asks for when its saved state cannot be read,
   * or to find older payments to an address added later. The state saved
   * so far is replaced at the first save. Refused while a payment of this
   * wallet waits: reading from the start forgets which notes it holds.
   */
  readAgain(): Promise<CoreState> {
    return this.exclusive(async () => {
      const { active } = this.requireUnlocked();
      if (this.wallet) {
        const status = JSON.parse(this.wallet.status()) as WalletStatusJson;
        if (this.unsent || status.pending) {
          throw new CoreError("Read the chain again once your last payment is mined: reading it from the start forgets which notes that payment holds");
        }
      }
      this.open(active, active.secret, null);
      this.emit();
      return this.snapshot();
    });
  }

  private async checkPassword(password: string): Promise<void> {
    const header = await this.store.header();
    if (!header) throw new CoreError("This browser has no wallet");
    const key = await this.deriveKey(password, header.kdf);
    if (!(await verifyCheck(key, header.check))) throw new CoreError("Wrong password");
  }

  // ---- following the chain ------------------------------------------------

  /** Wake the sync now (after a payment, or when the page comes back). */
  refresh(): void {
    this.wake?.();
  }

  private live(generation: number): boolean {
    return generation === this.generation && this.wallet !== null;
  }

  private pause(generation: number, ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      const self = this;
      function done() {
        clearTimeout(timer);
        if (self.wake === done) self.wake = null;
        resolve();
      }
      if (this.live(generation)) this.wake = done;
      else done();
    });
  }

  private async follow(generation: number): Promise<void> {
    let failures = 0;
    while (this.live(generation)) {
      try {
        await this.syncOnce(generation);
        failures = 0;
        if (!this.live(generation)) return;
        this.sync = { state: "idle" };
        this.emit();
        if (!this.publishing && this.publishDue() && this.now() >= this.publishAfter) {
          void this.publishAddress(generation);
        }
      } catch (error) {
        if (!this.live(generation)) return;
        failures++;
        this.sync = { state: "offline", error: messageOf(error) };
        this.emit();
      }
      await this.pause(generation, failures ? Math.min(POLL_MS * 2 ** failures, 5 * 60_000) : POLL_MS);
    }
  }

  private async syncOnce(generation: number): Promise<void> {
    const signal = this.controller.signal;
    const status = await this.api.status(signal);
    if (!this.live(generation)) return;
    this.network = {
      height: status.height,
      hashrate: status.hashrate_estimate_hps,
      checkpoint: status.checkpoint?.height ?? 0,
      targetSecs: status.target_block_secs,
      seen: this.now(),
    };
    while (this.live(generation) && this.wallet!.next() <= status.height) {
      this.sync = { state: "syncing" };
      this.emit();
      const before = this.wallet!.next();
      const page = await this.api.scan2(before, PAGE_BLOCKS, signal);
      if (!this.live(generation)) return;
      const tip = this.wallet!.addPage(page);
      this.emit();
      // Nothing new on this page, or the node is behind the status it gave.
      if (this.wallet!.next() === before || this.wallet!.next() > tip) break;
      // Save now and then: a long first read survives a closed tab.
      if (this.wallet!.next() - 1 - this.savedAt >= 1_000) await this.save(generation);
    }
    if (!this.live(generation)) return;
    const verified = (JSON.parse(this.wallet!.status()) as WalletStatusJson).verified;
    const newer = (status.checkpoint?.height ?? 0) > verified;
    if (newer || this.now() - this.lastCheckpoint >= CHECKPOINT_EVERY_MS) {
      const checkpoint = await this.api.checkpoint(signal);
      if (!this.live(generation)) return;
      if (checkpoint.trim() !== "null") this.confirmCheckpoint(checkpoint);
      this.lastCheckpoint = this.now();
    }
    await this.save(generation);
  }

  /**
   * The signed checkpoint (the JSON of /checkpoint), verified and checked
   * against what was read. On the mainnet it is verified over the block 1
   * this build was made with (`CHECKPOINT_GENESIS`): one signed over another
   * block 1 is refused, and a build without it accepts none. A rehearsal's
   * build also brings the keys it signs with (`CHECKPOINT_AUTHORITY`). The
   * testnet signs no genesis and confirms as it always did.
   */
  private confirmCheckpoint(checkpoint: string): boolean {
    if (!MAINNET) return this.wallet!.confirmCheckpoint(checkpoint);
    if (CHECKPOINT_AUTHORITY) {
      return this.wallet!.confirmCheckpointOnRehearsal(checkpoint, CHECKPOINT_GENESIS ?? "", CHECKPOINT_AUTHORITY);
    }
    return this.wallet!.confirmCheckpointOnGenesis(checkpoint, CHECKPOINT_GENESIS ?? "");
  }

  /** The state read so far, sealed. Skipped when nothing new was read. */
  private save(generation: number, force = false): Promise<void> {
    return this.exclusive(async () => {
      if (!this.live(generation) || !this.key || !this.active) return;
      const status = JSON.parse(this.wallet!.status()) as WalletStatusJson;
      const mark = `${status.height}/${status.verified}/${status.pending?.txid ?? ""}`;
      if (!force && mark === this.savedMark) return;
      const id = this.active.id;
      const state: StateRecord = { id, state: await seal(this.key, aad.state(id), this.wallet!.encodeState()) };
      if (!this.live(generation)) return;
      await this.store.write({ states: [state] });
      this.savedMark = mark;
      this.savedAt = status.height;
    });
  }

  /** Never noted, or noted more than `REPUBLISH_MS` ago. */
  private publishDue(): boolean {
    const secret = this.active?.secret;
    return !!secret && (!secret.published || this.now() - (secret.publishedAt ?? 0) >= REPUBLISH_MS);
  }

  /**
   * Makes the short address resolve: if no node knows it yet, the Worker
   * finds its Argon2id stamp (seconds) and the public node keeps the record.
   * A week later it runs again: the lookup alone keeps a known entry, and an
   * entry a full node dropped is noted again. The extra addresses follow.
   */
  private async publishAddress(generation: number): Promise<void> {
    if (!this.active || !this.publishDue() || this.publishing) return;
    const again = this.active.secret.published;
    this.publishing = true;
    this.emit();
    try {
      const signal = this.controller.signal;
      const known = await this.api.resolve(this.address.short, signal);
      if (!this.live(generation)) return;
      if (!known || !this.wasm.matchesShort(known, this.address.short, NETWORK)) {
        // Let the page draw "publishing" before the Worker is busy for seconds.
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (!this.live(generation)) return;
        this.record ??= this.wallet!.addressRecord();
        await this.api.publish(this.record, signal);
        if (!this.live(generation)) return;
      }
      await this.updateSecret(generation, { published: true, publishedAt: this.now() });
      this.publishFailures = 0;
      if (again) {
        for (const index of this.active?.secret.publishedExtra ?? []) void this.publishExtra(generation, index);
      }
    } catch {
      // Busy, offline or an older node: later, with the same stamp.
      this.publishFailures++;
      this.publishAfter = this.now() + Math.min(60_000 * 2 ** (this.publishFailures - 1), 15 * 60_000);
    } finally {
      if (this.live(generation)) {
        this.publishing = false;
        this.emit();
      }
    }
  }

  private updateSecret(generation: number, change: Partial<WalletSecret>): Promise<void> {
    return this.exclusive(async () => {
      if (!this.live(generation) || !this.key || !this.active) return;
      const secret = { ...this.active.secret, ...change };
      const record: WalletRecord = {
        id: this.active.id,
        order: this.active.order,
        secret: await sealSecret(this.key, this.active.id, secret),
      };
      await this.store.write({ wallets: [record] });
      this.active.secret = secret;
      const named = this.names.find((n) => n.id === record.id);
      if (named) named.name = secret.name;
    });
  }

  // ---- several wallets ----------------------------------------------------

  /** Another wallet in this browser (new words or restored ones, with `addresses` as in `create`), opened. */
  addWallet(name: string, phrase: string, addresses = 1): Promise<CoreState> {
    return this.exclusive(async () => {
      const { key } = this.requireOpen();
      if (!this.wasm.validPhrase(phrase)) throw new CoreError("Those are not 24 valid recovery words");
      checkAddresses(addresses);
      const records = await this.store.wallets();
      for (const record of records) {
        if ((await unsealSecret(key, record)).phrase === normalize(phrase)) {
          throw new CoreError("That wallet is already in this browser");
        }
      }
      const id = randomId();
      const order = Math.max(-1, ...records.map((r) => r.order)) + 1;
      const secret: WalletSecret = { name: cleanName(name), phrase: normalize(phrase), created: this.now(), published: false, addresses };
      const record: WalletRecord = { id, order, secret: await sealSecret(key, id, secret) };
      await this.store.write({ wallets: [record], active: id });
      this.names.push({ id, name: secret.name, order });
      this.open(record, secret, null);
      this.emit();
      return this.snapshot();
    });
  }

  switchWallet(id: string): Promise<CoreState> {
    return this.exclusive(async () => {
      const { key, active } = this.requireUnlocked();
      if (active.id === id) return this.snapshot();
      const record = (await this.store.wallets()).find((r) => r.id === id);
      if (!record) throw new CoreError("That wallet is not in this browser");
      const secret = await unsealSecret(key, record);
      const state = await this.savedState(key, id);
      await this.store.write({ active: id });
      this.open(record, secret, state);
      this.emit();
      return this.snapshot();
    });
  }

  renameWallet(id: string, name: string): Promise<CoreState> {
    return this.exclusive(async () => {
      const { key, active } = this.requireOpen();
      const record = (await this.store.wallets()).find((r) => r.id === id);
      if (!record) throw new CoreError("That wallet is not in this browser");
      const secret = { ...(await unsealSecret(key, record)), name: cleanName(name) };
      await this.store.write({ wallets: [{ ...record, secret: await sealSecret(key, id, secret) }] });
      if (active.id === id) active.secret = { ...active.secret, name: secret.name };
      const named = this.names.find((n) => n.id === id);
      if (named) named.name = secret.name;
      this.emit();
      return this.snapshot();
    });
  }

  /** Forget one wallet of several: its words must be written down elsewhere. */
  removeWallet(id: string): Promise<CoreState> {
    return this.exclusive(async () => {
      const { key, active } = this.requireOpen();
      const records = await this.store.wallets();
      if (records.length <= 1) throw new CoreError("This is the only wallet here: use “Forget this browser’s wallets”");
      const rest = records.filter((r) => r.id !== id);
      if (rest.length === records.length) throw new CoreError("That wallet is not in this browser");
      const next = rest[0]!;
      await this.store.write({ remove: [id], active: active.id === id ? next.id : active.id });
      this.names = this.names.filter((n) => n.id !== id);
      if (active.id === id) {
        const secret = await unsealSecret(key, next);
        this.open(next, secret, await this.savedState(key, next.id));
      }
      this.emit();
      return this.snapshot();
    });
  }

  /** Every wallet of this browser, gone (their words still restore them). */
  forgetAll(): Promise<CoreState> {
    return this.exclusive(async () => {
      this.close();
      this.key = null;
      this.names = [];
      await this.store.destroy();
      await this.tabLock.release();
      this.phase = "empty";
      this.emit();
      return this.snapshot();
    });
  }

  // ---- secrets --------------------------------------------------------------

  async revealPhrase(password: string): Promise<string> {
    const { active } = this.requireOpen();
    await this.checkPassword(password);
    return active.secret.phrase;
  }

  viewKey(): string {
    return this.requireOpen().wallet.viewKey();
  }

  incomingViewKey(): string {
    return this.requireOpen().wallet.incomingViewKey();
  }

  /**
   * Another receive address (point 4 of the 10/11 review): whoever pays two
   * of them cannot tell they paid one wallet. Payments to it are found from
   * the next block on, so it is made before it is given out; its short form
   * is published right after. If the words gave it out before (in another
   * app), what came to it earlier appears after `readAgain`.
   */
  async addAddress(): Promise<CoreState> {
    const generation = this.generation;
    const index = await this.exclusive(async () => {
      const { wallet } = this.requireOpen();
      if (wallet.addresses() >= MAX_ADDRESSES) {
        throw new CoreError(`A wallet has at most ${MAX_ADDRESSES} addresses`);
      }
      const index = wallet.addAddress();
      this.extra.push({ index, full: wallet.addressAt(index), short: wallet.shortAddressAt(index) });
      await this.saveNow(generation);
      return index;
    });
    await this.updateSecret(generation, { addresses: index + 1 });
    this.emit();
    void this.publishExtra(generation, index);
    return this.snapshot();
  }

  /** Makes an extra address's short form resolve, as `publishAddress` does. */
  private async publishExtra(generation: number, index: number): Promise<void> {
    const address = this.extra.find((a) => a.index === index);
    if (!address) return;
    try {
      const signal = this.controller.signal;
      const known = await this.api.resolve(address.short, signal);
      if (!this.live(generation) || !this.wallet) return;
      if (!known || !this.wasm.matchesShort(known, address.short, NETWORK)) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (!this.live(generation) || !this.wallet) return;
        await this.api.publish(this.wallet.addressRecordAt(index), signal);
        if (!this.live(generation)) return;
      }
      const published = [...new Set([...(this.active?.secret.publishedExtra ?? []), index])];
      await this.updateSecret(generation, { publishedExtra: published });
      this.emit();
    } catch {
      // Offline or busy: tried again the next time the wallet opens.
    }
  }

  /** Seals everything again under a new password, in one write. */
  changePassword(current: string, next: string): Promise<void> {
    return this.exclusive(async () => {
      const { key } = this.requireOpen();
      if (next.length < MIN_PASSWORD) throw new CoreError(`Use a password of ${MIN_PASSWORD} characters or more`);
      await this.checkPassword(current);
      const kdf: KdfParams = { memoryKib: KDF.memoryKib, iterations: KDF.iterations, salt: randomBytes(16) };
      const fresh = await this.deriveKey(next, kdf);
      const wallets: WalletRecord[] = [];
      for (const record of await this.store.wallets()) {
        wallets.push({ ...record, secret: await sealSecret(fresh, record.id, await unsealSecret(key, record)) });
      }
      const states: StateRecord[] = [];
      for (const record of await this.store.states()) {
        let state: Uint8Array;
        try {
          state = await unseal(key, aad.state(record.id), record.state);
        } catch {
          // A state that cannot be decrypted stays as it is, still unreadable,
          // for the person to read the chain again (it is not dropped).
          states.push(record);
          continue;
        }
        states.push({ id: record.id, state: await seal(fresh, aad.state(record.id), state) });
      }
      const header = await this.store.header();
      await this.store.write({
        header: { version: 1, kdf, check: await sealCheck(fresh), created: header?.created ?? this.now() },
        wallets,
        states,
      });
      this.key = fresh;
    });
  }

  // ---- paying ---------------------------------------------------------------

  /**
   * Who a payment goes to. A short address is looked up at the public node,
   * and its answer is checked here: the short address is a digest of the full
   * one, so the node cannot hand over somebody else's. An exchange's
   * integrated address is its short address plus a customer code.
   */
  async resolve(text: string): Promise<Recipient> {
    const { address, amount } = parsePaymentText(text);
    const kind = this.wasm.addressKind(address, NETWORK);
    const idInput = this.wasm.zokaIdInput(address, NETWORK);
    if (kind === "full") {
      const short = this.wasm.shortOf(address, NETWORK);
      return { full: address, short, shown: short, idInput, ...(amount ? { amount } : {}) };
    }
    let short = address;
    let tag: string | undefined;
    if (kind === "integrated") {
      short = this.wasm.integratedShort(address, NETWORK);
      tag = this.wasm.integratedTag(address, NETWORK);
    } else if (kind !== "short") {
      throw new CoreError(`That is not a ${NETWORK_NAME} address`);
    }
    const full = await this.api.resolve(short, this.controller.signal);
    if (!full) {
      throw new CoreError(`Nobody has published that ${TERMS.address} yet: ask for the ${TERMS.full}`);
    }
    if (!this.wasm.matchesShort(full, short, NETWORK)) {
      throw new CoreError("The node answered with an address that does not match: payment stopped");
    }
    const shown = MAINNET ? address : short;
    return { full, short, shown, idInput, ...(tag !== undefined ? { tag } : {}), ...(amount ? { amount } : {}) };
  }

  quote(amountAtoms: bigint): Quote {
    return JSON.parse(this.requireOpen().wallet.quote(amountAtoms)) as Quote;
  }

  /**
   * Proves the payment here (seconds of WebAssembly), keeps its notes
   * reserved, and hands it to the public node, which relays it to the miners.
   * With `tag` (an integrated address's customer code), the note starts with
   * it, as the exchange's wallet reads it.
   */
  send(to: string, amountAtoms: bigint, memo: string, tag?: string): Promise<Sent> {
    return this.exclusive(async () => {
      const { wallet } = this.requireOpen();
      const generation = this.generation;
      if (this.unsent) throw new CoreError("A payment is still waiting to reach the network");
      if (memoBytes(memo) > MEMO_BYTES) throw new CoreError(`The note can have ${MEMO_BYTES} bytes at most`);
      if (tag !== undefined && tagNoteBytes(tag, memo) > MEMO_BYTES) {
        throw new CoreError(`With this customer code the note can have ${MEMO_BYTES - tagNoteBytes(tag, "") - 1} bytes at most`);
      }
      if (this.wasm.addressKind(to, NETWORK) !== "full") throw new CoreError("Pay to a full address");
      let note = memo;
      if (tag !== undefined) {
        try {
          note = this.wasm.tagMemo(tag, memo);
        } catch (error) {
          throw new CoreError(messageOf(error));
        }
      }
      const multiCapable = typeof (wallet as { planMulti?: unknown; proveNext?: unknown }).planMulti === "function"
        && typeof (wallet as { proveNext?: unknown }).proveNext === "function";
      const quote = multiCapable ? (JSON.parse(wallet.quote(amountAtoms)) as Quote) : null;
      if (multiCapable && quote && quote.enough && (quote.transactions ?? 1) > 1) {
        const w = wallet as unknown as {
          planMulti(to: string, amountAtoms: bigint, memo: string): string;
          proveNext(): string;
          clearQueue?(): void;
          lastTransaction(): Uint8Array;
        };
        const total = quote.transactions!;
        this.busy = "proving";
        this.sendProgress = { step: 1, total, phase: "proving" };
        this.emit();
        const txids: string[] = [];
        let totalFee = 0;
        let totalAmount = 0;
        let lastExpiry = 0;
        try {
          await new Promise((resolve) => setTimeout(resolve, 30));
          w.planMulti(to, amountAtoms, note);
          for (let i = 0; i < total; i++) {
            const step = i + 1;
            this.busy = "proving";
            this.sendProgress = { step, total, phase: "proving" };
            this.emit();
            await new Promise((resolve) => setTimeout(resolve, 16));
            const proved = JSON.parse(w.proveNext()) as Omit<Sent, "delivered">;
            const bytes = w.lastTransaction();
            this.unsent = { txid: proved.txid, bytes, uncertain: false };
            await this.saveNow(generation);
            this.sendProgress = { step, total, phase: "sending" };
            this.emit();
            const delivered = await this.deliver(generation);
            if (!delivered) {
              w.clearQueue?.();
              const prefix = txids.length > 0 ? `Sent ${txids.length} of ${total} transactions before step ${step} could not be confirmed. ` : "";
              throw new CoreError(`${prefix}The network did not confirm step ${step}; its funds stay reserved until mined or expired.`);
            }
            txids.push(proved.txid);
            totalFee += proved.fee_atoms;
            totalAmount += proved.amount_atoms;
            lastExpiry = proved.expiry;
          }
          return {
            txid: txids[0] ?? "",
            txids,
            transactions: txids.length,
            amount_atoms: totalAmount,
            fee_atoms: totalFee,
            expiry: lastExpiry,
            delivered: true,
          };
        } catch (error) {
          w.clearQueue?.();
          if (txids.length > 0 && error instanceof CoreError && !error.message.includes("transactions")) {
            throw new CoreError(`Sent ${txids.length} of ${total} transactions (${txids.join(", ")}) before step ${txids.length + 1} failed: ${error.message}`);
          }
          throw error instanceof CoreError ? error : new CoreError(messageOf(error));
        } finally {
          this.busy = null;
          this.sendProgress = null;
          this.emit();
        }
      }
      this.busy = "proving";
      this.sendProgress = null;
      this.emit();
      let proved: Omit<Sent, "delivered">;
      let bytes: Uint8Array;
      try {
        // Let the page draw "proving" before the Worker is busy for seconds.
        await new Promise((resolve) => setTimeout(resolve, 30));
        proved = JSON.parse(wallet.prove(to, amountAtoms, note)) as Omit<Sent, "delivered">;
        bytes = wallet.lastTransaction();
      } catch (error) {
        this.busy = null;
        this.emit();
        throw new CoreError(messageOf(error));
      }
      this.unsent = { txid: proved.txid, bytes, uncertain: false };
      await this.saveNow(generation);
      return { ...proved, delivered: await this.deliver(generation) };
    });
  }

  /** Try again to hand the proved payment to the network. */
  resubmit(): Promise<boolean> {
    return this.exclusive(async () => {
      this.requireOpen();
      if (!this.unsent) return true;
      return this.deliver(this.generation);
    });
  }

  /**
   * Stop sending again a payment whose delivery is unknown. Its notes stay
   * reserved (bug bounty, 26/12/2026): it may have reached the node, and a
   * lookup that does not find it is no proof (the node may still be
   * verifying it). Freed, they would show as available while a block can
   * still take the payment, and paying again would pay twice. They come
   * back by themselves once it can no longer be mined (`pending.expiry`).
   */
  cancelUnsent(): Promise<CoreState> {
    return this.exclusive(async () => {
      this.requireOpen();
      this.unsent = null;
      this.emit();
      return this.snapshot();
    });
  }

  /**
   * Hands the proved payment to the node. A refusal frees its notes only if
   * no upload of it can have arrived before. Otherwise (bug bounty,
   * 26/12/2026) the refusal may be of the copy: the first upload was mined
   * or waits, and the node refuses the copy for its spent notes. Then the
   * payment is looked up, and its notes stay reserved whatever the lookup
   * says, as the node's CLI does (stark_wallet.rs, submit_payment).
   */
  private async deliver(generation: number): Promise<boolean> {
    const unsent = this.unsent;
    if (!unsent) return true;
    this.busy = "sending";
    this.emit();
    try {
      await this.api.submit(unsent.bytes, unsent.txid, this.controller.signal);
      this.unsent = null;
      return true;
    } catch (error) {
      if (!this.live(generation)) return false;
      const refusal = error instanceof ApiError && error.refused ? error : null;
      if (refusal && !unsent.uncertain && !refusal.afterUncertain) {
        // The node checked it and said no: nothing will spend those notes.
        this.wallet!.release();
        this.unsent = null;
        await this.saveNow(generation);
        throw new CoreError(`The network refused the payment: ${refusal.message}`);
      }
      unsent.uncertain = true;
      if (refusal && (await this.heldByNode(unsent.txid, generation))) {
        // Refused as a copy of itself: the first upload is in.
        this.unsent = null;
        return true;
      }
      return false;
    } finally {
      this.busy = null;
      this.emit();
      this.refresh();
    }
  }

  /** Whether the node says it holds the payment `txid` (a failed lookup: no). */
  private async heldByNode(txid: string, generation: number): Promise<boolean> {
    const known = await this.api.transaction(txid, this.controller.signal).catch(() => null);
    return this.live(generation) && heldByNode(known, txid);
  }

  /** `save` for callers already inside `exclusive`. */
  private async saveNow(generation: number): Promise<void> {
    if (!this.live(generation) || !this.key || !this.active) return;
    const id = this.active.id;
    await this.store.write({ states: [{ id, state: await seal(this.key, aad.state(id), this.wallet!.encodeState()) }] });
    this.savedMark = "";
  }

  qr(text: string): Uint8Array {
    return this.wasm.qrMatrix(text);
  }
}

/**
 * Bug bounty (26/12/2026): a restored wallet opened with its main address
 * only, and an address added later is read from then on, so payments the
 * words had received at their other addresses never appeared. A restore
 * says how many there were, and they are all read from block 1.
 */
function checkAddresses(addresses: number): void {
  if (!Number.isInteger(addresses) || addresses < 1 || addresses > MAX_ADDRESSES) {
    throw new CoreError(`A wallet has 1 to ${MAX_ADDRESSES} addresses`);
  }
}

function cleanName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ").slice(0, 40);
  return trimmed || "Wallet";
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Something went wrong";
}

