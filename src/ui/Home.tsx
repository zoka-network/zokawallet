import { useState } from "react";
import type { Movement } from "../core/wallet-core";
import { TERMS, TICKER } from "../config";
import { formatZka } from "../lib/amount";
import { MovementDialog, MovementList } from "./Activity";
import type { Tab } from "./App";
import { CopyButton, Icon, PageHead, Panel, Qr } from "./components";
import { useWallet } from "./context";
import { formatHashrate, plural } from "./format";

// The overview: the balance and what it is made of, the latest payments, the
// address to receive and what this browser checked of the chain.

const RECENT = 6;

export function Overview({ go }: { go: (tab: Tab) => void }) {
  const { client, state } = useWallet();
  const [open, setOpen] = useState<Movement | null>(null);
  /** What the last "Send again" got: no answer, or why it failed. */
  const [retried, setRetried] = useState<string | null>(null);
  const wallet = state?.wallet;
  if (!state || !wallet) return null;
  const total = BigInt(wallet.spendable) + BigInt(wallet.immature) + BigInt(wallet.reserved);
  const syncing = state.sync.state === "syncing" || !wallet.inSync;
  const offline = state.sync.state === "offline";
  const recent = wallet.history.slice(0, RECENT);
  const sending = state.busy === "sending";
  const back = wallet.pending ? ` at block #${wallet.pending.expiry.toLocaleString("en")}` : "";
  const sendAgain = () => {
    setRetried(null);
    client.resubmit().then(
      (delivered) => setRetried(delivered ? null : "The network has not confirmed it yet. Try again in a while."),
      (error: Error) => setRetried(error.message),
    );
  };

  return (
    <>
      <PageHead eyebrow={`${wallet.name} · Total balance`}>
        <h1 className="balance">
          {formatZka(total)}
          <span className="unit">{TICKER}</span>
        </h1>
        <div className="status-line">
          <span className={`dot${offline ? " off" : syncing ? " busy" : ""}`} />
          <span>
            {offline
              ? "Offline · trying again"
              : syncing
                ? `Reading the chain · ${wallet.height.toLocaleString("en")} of ${wallet.tip.toLocaleString("en")}`
                : "Up to date"}
          </span>
          <span>Block {wallet.height.toLocaleString("en")}</span>
          <span>{wallet.verified ? `Checkpoint #${wallet.verified.toLocaleString("en")}` : "Checkpoint pending"}</span>
        </div>
        <div className="page-actions">
          <button type="button" className="btn primary wide" onClick={() => go("send")}>
            <Icon name="send" />
            Send
          </button>
          <button type="button" className="btn wide" onClick={() => go("receive")}>
            <Icon name="receive" />
            Receive
          </button>
        </div>
      </PageHead>

      {(wallet.unsent || wallet.pending || !wallet.published) && (
        <div className="banners">
          {wallet.unsent && (
            <div className="banner amber" role="alert">
              <Icon name="alert" />
              <div className="grow">
                <p>
                  {`A payment was proved here, but the network has not confirmed receiving it: it may have. Its ${TICKER} stay held until it is mined or, if it never arrived, until they come back${back}.`}
                </p>
                <div className="row">
                  <button type="button" className="btn small" disabled={sending} onClick={sendAgain}>
                    {sending ? "Sending…" : "Send again"}
                  </button>
                  <button type="button" className="btn small" disabled={sending} onClick={() => void client.cancelUnsent()}>
                    Stop trying
                  </button>
                </div>
                {retried && <p className="hint" style={{ marginTop: 10 }}>{retried}</p>}
              </div>
            </div>
          )}
          {wallet.pending && !wallet.unsent && (
            <div className="banner">
              <Icon name="clock" />
              <p className="grow">{`Your last payment is waiting for a block. The rest of the balance can be sent once it is mined. If no block takes it, its ${TICKER} come back${back}.`}</p>
            </div>
          )}
          {!wallet.published && (
            <div className="banner">
              <Icon name="light" />
              <p className="grow">
                {wallet.publishing
                  ? `Activating your ${TERMS.address}. This takes a few seconds.`
                  : `Your ${TERMS.address} activates once the network answers. Until then, share the ${TERMS.full}.`}
              </p>
            </div>
          )}
        </div>
      )}

      <div className="stats money block-gap">
        <div className="stat">
          <p className="label">Available</p>
          <p className="stat-value">{formatZka(wallet.spendable)} {TICKER}</p>
          <p className="stat-hint">Ready to send</p>
        </div>
        <div className="stat">
          <p className="label">Waiting for a block</p>
          <p className={`stat-value${wallet.reserved > 0 ? " amber" : ""}`}>{formatZka(wallet.reserved)} {TICKER}</p>
          <p className="stat-hint">{wallet.reserved > 0 ? "Held in a payment waiting for a block" : "No payment pending"}</p>
        </div>
        <div className="stat">
          <p className="label">Maturing</p>
          <p className="stat-value">{formatZka(wallet.immature)} {TICKER}</p>
          <p className="stat-hint">Mined, not spendable yet</p>
        </div>
        <div className="stat">
          <p className="label">{(wallet.maxSendableAllTxs ?? 0) > 1 ? "Max sendable" : "Max in one payment"}</p>
          <p className="stat-value">{formatZka(wallet.maxSendableAll && wallet.maxSendableAll > 0 ? wallet.maxSendableAll : wallet.maxSendable)} {TICKER}</p>
          <p className="stat-hint">
            {(wallet.maxSendableAllTxs ?? 0) > 1 ? `In ${wallet.maxSendableAllTxs} automatic tx` : "After the network fee"}
          </p>
        </div>
      </div>

      <div className="overview-grid">
        <Panel
          title="Recent activity"
          action={
            wallet.history.length > 0 ? (
              <button type="button" className="link" onClick={() => go("activity")}>
                All activity →
              </button>
            ) : undefined
          }
        >
          {recent.length === 0 ? (
            <p className="empty">{wallet.inSync ? `No payments yet. Share your address to receive ${TICKER}.` : "Reading the chain… payments appear here."}</p>
          ) : (
            <MovementList items={recent} compact onOpen={setOpen} />
          )}
        </Panel>

        <Panel
          title="Receive"
          action={
            <button type="button" className="link" onClick={() => go("receive")}>
              Details →
            </button>
          }
        >
          <div className="panel-body receive-mini">
            {wallet.published ? (
              <>
                <Qr text={wallet.short} label={`QR code of the ${TERMS.address}`} />
                <p className="mono">{wallet.short}</p>
                <CopyButton text={wallet.short} label="Copy address" small />
              </>
            ) : (
              <>
                <p className="hint center">{`The ${TERMS.address} and its QR appear here once it is active. The ${TERMS.full} works already.`}</p>
                <CopyButton text={wallet.address} label={`Copy ${TERMS.full}`} small />
              </>
            )}
          </div>
        </Panel>
      </div>

      <h2 className="heading section-gap section-title">Network</h2>
      <div className="stats">
        <div className="stat">
          <p className="label">Chain tip</p>
          <p className="stat-value">#{wallet.tip.toLocaleString("en")}</p>
          <p className="stat-hint">The latest block the node knows</p>
        </div>
        <div className="stat">
          <p className="label">Read here</p>
          <p className="stat-value">#{wallet.height.toLocaleString("en")}</p>
          <p className="stat-hint">Each page checked against its block header</p>
        </div>
        <div className="stat">
          <p className="label">Signed checkpoint</p>
          <p className="stat-value">{wallet.verified ? `#${wallet.verified.toLocaleString("en")}` : "Not yet"}</p>
          <p className="stat-hint">Ed25519 + ML-DSA-65, by 2 of the 3 authority keys</p>
        </div>
        <div className="stat">
          <p className="label">Network hashrate</p>
          <p className="stat-value">{state.network ? formatHashrate(state.network.hashrate) : "—"}</p>
          <p className="stat-hint">Estimated from the difficulty</p>
        </div>
      </div>
      {/* What the light wallet checks (crates/zoka-pq-pool/src/light.rs): each
          block against its header, and the chain read against the signed
          checkpoint. No proof of work: past the checkpoint, the pages are the
          node's word (bug bounty, 26/12/2026: this said "checked by their work"). */}
      <p className="note" style={{ marginTop: 18 }}>
        {wallet.verified > 0
          ? `Up to block #${wallet.verified.toLocaleString("en")}, what this browser read matches the latest checkpoint the Zoka team signed.`
          : "No checkpoint the Zoka team signed covers what this browser read yet."}
        {wallet.height > wallet.verified
          ? ` ${wallet.verified > 0 ? `The ${plural(wallet.height - wallet.verified, "block")} after it ${wallet.height - wallet.verified === 1 ? "is" : "are"}` : "Until one does, it is"} taken on trust from the node this wallet reads: this browser does not check proof of work. A payment built on a wrong chain is refused by the network.`
          : ""}
        {offline && state.sync.error ? ` Last error: ${state.sync.error}` : ""}
      </p>

      {open && <MovementDialog movement={open} onClose={() => setOpen(null)} />}
    </>
  );
}
