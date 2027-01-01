# Zoka Web Wallet

The web wallet of Zoka Quantic, served at `wallet.zoka.network`. It runs on the
Zoka Quantic Testnet (v3) only.

![The Overview page of the web wallet](docs/images/wallet.png)

Everything that touches the keys runs in the browser:

- The 24 recovery words make the same wallet as in ZSilent and ZKAPriv: BIP-39
  entropy is the seed, and the account is `Account::from_seed(seed, 2, 0)`.
- The wallet reads the chain from the node's public API (`api.zokascan.cc`)
  with `/scan2` pages. Every visitor downloads the same pages, so the node does
  not learn which wallet is reading. Each page is checked against its block
  header, and the result is checked against the latest checkpoint signed by
  two of the network's three authority keys (each Ed25519 and ML-DSA-65).
- A payment is planned and proved (STARK) in a Web Worker. Only the proved
  payment goes to `POST /transactions`. The public node relays it to its peers
  like a payment from any other peer.
- The short address becomes resolvable when the wallet publishes its record to
  `POST /address`. The record carries an Argon2id work stamp that the browser
  finds itself. When a short address is resolved, the browser checks that the
  full address it receives matches. A node cannot hand over somebody else's
  address.

The Rust code is the same that the node and the phone run. It lives in the
node repository: `crates/zoka-pq-pool` (light wallet, proofs), `crates/zoka-light`
(checkpoints, address stamps) and `crates/zoka-pq-wallet-wasm` (this
WebAssembly). `src/wasm/SOURCE.txt` records the commit and the SHA-256 of the
copy in this repository.

## What the browser keeps

The browser keeps a vault in IndexedDB. The words, the wallet names and what
each wallet read of the chain are sealed with AES-256-GCM. The key comes from
the password through Argon2id (64 MiB, 3 passes, a random salt). Each sealed
blob names its wallet and role in the associated data, so blobs cannot be
swapped. One password opens every wallet of the browser. The wallet locks
after 10 minutes without input.

A web wallet is as safe as the browser and the code the site serves. For
larger amounts use ZSilent or ZKAPriv. `public/_headers` limits the page to its
own code and to the node's API. It allows no inline script, no other origin and
no framing. Every build lists the SHA-256 of each file it serves in
`/SHA256SUMS.txt`.

## Layout

The pages follow ZokaScan and zoka.network: a top bar with the sections
(Overview, Send, Receive, Activity, Settings), the wallet menu and the lock, and
panels below it. Creating, restoring and unlocking put the steps in a panel
next to what the wallet is. Recovery words, the view key, the password and
adding a wallet open in a window. Below 900 px the sections take a second row
of the bar and the panels stack in one column.

## Develop

```sh
npm install
npm run dev        # http://localhost:8090
npm test           # amounts, links, the core with the real WebAssembly, the pages
npm run build      # dist/ and dist/SHA256SUMS.txt
node scripts/e2e-browser.mjs [out-dir]   # headless Chrome against the testnet, 1440 px
E2E_WIDTH=390 node scripts/e2e-browser.mjs [out-dir]   # the same at a phone's width
```

To update the WebAssembly, run these commands from the node repository:

```sh
cd crates/zoka-pq-wallet-wasm
wasm-pack build --release --target web --out-dir pkg --no-pack
```

Then run `npm run update-wasm -- <node repository>` here.

## The mainnet wallet (ready, not published)

One site per network: the network is fixed when the site is built
(`docs/HOJA-MAINNET.md` of the node repository, D3). Without variables the
build is the testnet wallet, as today. The mainnet one needs its node's API,
its explorer and the hash of its block 1, and refuses to build without them:

```sh
VITE_ZOKA_NETWORK=mainnet \
VITE_ZOKA_API=https://<mainnet API> \
VITE_ZOKA_EXPLORER=https://<mainnet explorer> \
VITE_ZOKA_CHECKPOINT_GENESIS=<64-hex hash of block 1> \
npm run build
```

What changes on the mainnet:

- The coin is **ZOKA** (`TICKER`, the same as the WebAssembly's `ticker(1)`).
- There is one address, `ZQ…`, always 63 characters. An exchange's deposit
  address looks the same, with its customer code inside. The long form behind
  it is the "full payment key", shown only on request.
- The Zoka ID covers the whole address, customer code included
  (`zokaIdInput`), so a changed code changes the ID.
- `dist/_headers` lets the page reach that API instead of `api.zokascan.cc`.
- Each checkpoint is confirmed over the block 1 given at build time
  (`confirmCheckpointOnGenesis`, node 5.5.0): the mainnet's checkpoints sign
  `chain_id | genesis | height | hash`, so one signed for a rehearsal, or for
  any other chain with the same id, never holds here. The hash comes with the
  build, never from the node. A rehearsal builds with its own block 1; once
  the WebAssembly has the mainnet's genesis compiled in, that one counts. The
  testnet signs no genesis and confirms its checkpoints as before.
- A rehearsal of the mainnet signs with its own keys, before the genesis. Its
  build takes the rehearsal's authority file, in the format of the node's
  `crates/zoka-light/authority/quantic-mainnet.json`, from
  `ZOKA_CHECKPOINT_AUTHORITY_FILE`. The node and the phone read the same
  variable. The file is checked when the site is built, and each checkpoint
  is confirmed over the block 1 and those keys
  (`confirmCheckpointOnRehearsal`). A testnet build refuses the variable.
  Once the WebAssembly has the mainnet's genesis compiled in, it ignores the
  file.

`src/lib/network.test.ts` and the mainnet test in `wallet-core.test.ts` check
it against the node's fixed vectors.

## View keys

In Settings → View keys, the wallet derives the incoming-only key of the open
account. The words, the address and the vault do not change. Incoming-only is the
default; to show the balance and the payments sent, choose Full history and
balance. Closing or locking the wallet removes the dialog. The keys are never
added to the state the Worker sends, to IndexedDB or to network requests.
`viewKey()` returns the full key and `incomingViewKey()` the limited one.

The engine marks the change of the payments it makes. An incoming-only key cannot
tell older, unmarked change from any other payment received, and the page says so.
That total is not shown as a balance.

## License

[MIT](LICENSE). The bundled fonts keep their own licenses.
