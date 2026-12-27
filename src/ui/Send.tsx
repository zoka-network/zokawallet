import { useCallback, useState } from "react";
import { EXPLORER, MAINNET, MEMO_BYTES, NETWORK_NAME, TERMS, TICKER } from "../config";
import type { Recipient, Sent } from "../core/wallet-core";
import { AmountError, atomsToInput, formatZka, linkAmountToInput, memoBytes, parseZka, tagNoteBytes } from "../lib/amount";
import { middle, parsePaymentText } from "../lib/payment";
import { CopyButton, Field, Icon, PageHead, Panel, useElapsed } from "./components";
import { useWallet } from "./context";
import { Scanner, canScan } from "./Scanner";
import { ZokaIdRow } from "./ZokaId";

type Step =
  | { step: "form" }
  | { step: "review"; recipient: Recipient; amount: bigint; fee: bigint; transactions: number; memo: string }
  | { step: "working" }
  | { step: "done"; sent: Sent }
  | { step: "failed"; error: string };

const STEP_NAMES: Record<Step["step"], string> = {
  form: "Payment",
  review: "Review",
  working: "Proving",
  done: "Sent",
  failed: "Not sent",
};

export function Send({ initial, onDone, onActivity }: { initial?: string; onDone: () => void; onActivity: () => void }) {
  const { client, state } = useWallet();
  const [flow, setFlow] = useState<Step>({ step: "form" });
  const prefill = initial ? parsePaymentText(initial) : null;
  const [to, setTo] = useState(prefill?.address ?? "");
  const [amount, setAmount] = useState(prefill?.amount ? linkAmountToInput(prefill.amount) : "");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<{ field: "to" | "amount" | "memo" | "form"; text: string } | null>(null);
  const [checking, setChecking] = useState(false);
  const [scanning, setScanning] = useState(false);
  const wallet = state?.wallet;

  const onScanned = useCallback((text: string) => {
    setScanning(false);
    const read = parsePaymentText(text);
    setTo(read.address);
    if (read.amount) setAmount(linkAmountToInput(read.amount));
    setError(null);
  }, []);

  if (!wallet) return null;

  const review = async () => {
    setError(null);
    let atoms: bigint;
    try {
      atoms = parseZka(amount);
    } catch (e) {
      setError({ field: "amount", text: e instanceof AmountError ? e.message : "That is not an amount" });
      return;
    }
    if (memoBytes(memo) > MEMO_BYTES) {
      setError({ field: "memo", text: `The note can have ${MEMO_BYTES} bytes at most` });
      return;
    }
    setChecking(true);
    try {
      const recipient = await client.resolve(to).catch((e: Error) => {
        setError({ field: "to", text: e.message });
        return null;
      });
      if (!recipient) return;
      if (recipient.tag !== undefined && tagNoteBytes(recipient.tag, memo) > MEMO_BYTES) {
        const room = MEMO_BYTES - tagNoteBytes(recipient.tag, "") - 1;
        setError({ field: "memo", text: `This address carries a customer code: the note can have ${room} bytes at most` });
        return;
      }
      const quote = await client.quote(atoms);
      if (!quote.enough) {
        setError({ field: "amount", text: quote.reason ?? `Not enough ${TICKER} for this payment` });
        return;
      }
      setFlow({ step: "review", recipient, amount: atoms, fee: BigInt(quote.fee_atoms ?? 0), transactions: Math.max(1, quote.transactions ?? 1), memo });
    } finally {
      setChecking(false);
    }
  };

  const send = (target: Extract<Step, { step: "review" }>) => {
    setFlow({ step: "working" });
    client.send(target.recipient.full, target.amount, target.memo, target.recipient.tag).then(
      (sent) => setFlow({ step: "done", sent }),
      (e: Error) => setFlow({ step: "failed", error: e.message }),
    );
  };

  const blocked = wallet.unsent
    ? "The network has not confirmed receiving your last payment: see the overview."
    : wallet.pending
      ? "Your last payment is waiting for a block. Send again once it is mined."
      : null;

  let body;
  if (flow.step === "working") {
    body = <SendWorking />;
  } else if (flow.step === "done") {
    const { sent } = flow;
    const txids = sent.txids && sent.txids.length > 0 ? sent.txids : [sent.txid];
    const txCount = Math.max(1, sent.transactions ?? txids.length);
    body = (
      <div className="panel-body stack">
        <div className="working" style={{ padding: "20px 0 6px" }}>
          <span className={`mark${sent.delivered ? "" : " bad"}`}>
            <Icon name={sent.delivered ? "check" : "alert"} />
          </span>
          <p className="step-title">
            {sent.delivered ? (txCount > 1 ? `${txCount} transactions sent` : "Payment sent") : "Delivery not confirmed"}
          </p>
          <p className="amount-big">
            {formatZka(sent.amount_atoms)}
            <span className="unit" style={{ fontSize: 13, verticalAlign: "middle" }}>
              {TICKER}
            </span>
          </p>
          <p className="muted">
            {sent.delivered
              ? txCount > 1
                ? "Every transaction was accepted and joins the chain over the next blocks."
                : "It joins the chain with the next block, usually within a few minutes."
              : `The network did not confirm receiving it, so it may have. Its ${TICKER} stay held: send it again from the overview. If it never arrived, they come back at block #${sent.expiry.toLocaleString("en")}.`}
          </p>
        </div>
        <div className="address-box stack">
          <p className="label">{txCount > 1 ? `Payment ids (${txCount})` : "Payment id"}</p>
          {txids.slice(0, 6).map((id) => (
            <div key={id} className="row" style={{ gap: 8, justifyContent: "space-between", alignItems: "center" }}>
              <p className="mono" style={{ fontSize: 12, wordBreak: "break-all" }}>{id}</p>
              <CopyButton text={id} label="Copy" small />
            </div>
          ))}
          {txids.length > 6 && <p className="hint">…and {txids.length - 6} more in Activity.</p>}
          {txids.length === 1 && (
            <div className="actions start">
              <CopyButton text={sent.txid} label="Copy id" small />
              <a className="btn small" href={`${EXPLORER}/search/${sent.txid}`} target="_blank" rel="noreferrer noopener">
                View on ZokaScan
                <Icon name="external" />
              </a>
            </div>
          )}
        </div>
        <div className="actions">
          <button type="button" className="btn" onClick={onActivity}>
            Activity
          </button>
          <button type="button" className="btn primary wide" onClick={onDone}>
            Done
          </button>
        </div>
      </div>
    );
  } else if (flow.step === "failed") {
    body = (
      <div className="panel-body stack">
        <div className="working" style={{ padding: "20px 0 6px" }}>
          <span className="mark bad">
            <Icon name="alert" />
          </span>
          <p className="step-title">The payment was not sent</p>
          <p className="muted">{flow.error}</p>
        </div>
        <div className="actions">
          <button type="button" className="btn primary wide" onClick={() => setFlow({ step: "form" })}>
            Back
          </button>
        </div>
      </div>
    );
  } else if (flow.step === "review") {
    const total = flow.amount + flow.fee;
    body = (
      <div className="panel-body stack">
        <dl className="facts flush">
          <dt>To</dt>
          <dd>
            <span className="mono" style={{ fontSize: 13 }}>
              {flow.recipient.shown || middle(flow.recipient.full, 14)}
            </span>
            {flow.recipient.short && <span className="hint" style={{ display: "block", marginTop: 4 }}>{`${TERMS.Full} checked against this ${TERMS.address} here.`}</span>}
          </dd>
          {flow.recipient.short && (
            <>
              <dt>Zoka ID</dt>
              <dd>
                <ZokaIdRow input={flow.recipient.idInput} label="" />
                <span className="hint" style={{ display: "block", marginTop: 6 }}>
                  Ask the recipient for their code and compare it before you send.
                </span>
              </dd>
            </>
          )}
          {flow.recipient.tag !== undefined && (
            <>
              <dt>Customer code</dt>
              <dd>
                <span className="mono" style={{ fontSize: 13 }}>
                  {flow.recipient.tag}
                </span>
                <span className="hint" style={{ display: "block", marginTop: 4 }}>
                  Part of the address: it travels encrypted in the note, so the recipient knows the payment is yours.
                </span>
              </dd>
            </>
          )}
          <dt>Amount</dt>
          <dd>{formatZka(flow.amount)} {TICKER}</dd>
          {flow.transactions > 1 && (
            <>
              <dt>Transactions</dt>
              <dd>{flow.transactions} automatic (up to 8 notes each)</dd>
            </>
          )}
          <dt>{flow.transactions > 1 ? "Total fee" : "Network fee"}</dt>
          <dd>{formatZka(flow.fee)} {TICKER}</dd>
          <dt>Total</dt>
          <dd className="total">{formatZka(total)} {TICKER}</dd>
          {flow.memo && (
            <>
              <dt>Note</dt>
              <dd>{flow.memo}</dd>
            </>
          )}
        </dl>
        <p className="hint">
          {flow.transactions > 1
            ? `This payment splits automatically into ${flow.transactions} transactions. Keep this tab open until every proof finishes; each accepted step is saved immediately.`
            : "The payment's proof is made in this browser and takes a few seconds: keep this tab open. Only the proved payment is sent to the network."}
        </p>
        <div className="actions">
          <button type="button" className="btn" onClick={() => setFlow({ step: "form" })}>
            Edit
          </button>
          <button type="button" className="btn primary wide" onClick={() => send(flow)}>
            Send {formatZka(flow.amount)} {TICKER}
          </button>
        </div>
      </div>
    );
  } else {
    body = (
      <form
        className="panel-body stack"
        onSubmit={(e) => {
          e.preventDefault();
          void review();
        }}
      >
        <Field
          label="To"
          error={error?.field === "to" ? error.text : null}
          hint={
            MAINNET
              ? `A ${NETWORK_NAME} address (ZQ…), an exchange's deposit address included.`
              : "A short, full or exchange deposit (integrated) Zoka Quantic Testnet address."
          }
          right={
            <div className="row" style={{ gap: 14 }}>
              {navigator.clipboard?.readText && (
                <button type="button" className="link" onClick={() => navigator.clipboard.readText().then((text) => onScanned(text), () => undefined)}>
                  Paste
                </button>
              )}
              {canScan() && (
                <button type="button" className="link" onClick={() => setScanning(true)}>
                  Scan QR
                </button>
              )}
            </div>
          }
        >
          {(id) => (
            <textarea
              id={id}
              className="textarea"
              rows={3}
              value={to}
              placeholder="zqtest2…"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              onChange={(e) => {
                setError(null);
                setTo(e.target.value);
              }}
            />
          )}
        </Field>
        <Field
          label="Amount"
          error={error?.field === "amount" ? error.text : null}
          hint={
            (wallet.maxSendableAllTxs ?? 0) > 1 && (wallet.maxSendableAll ?? 0) > 0
              ? `Available: ${formatZka(wallet.spendable)} ${TICKER} · Full balance splits across ${wallet.maxSendableAllTxs} automatic tx`
              : `Available: ${formatZka(wallet.spendable)} ${TICKER}`
          }
          right={
            (wallet.maxSendableAll || wallet.maxSendable) > 0 ? (
              <button
                type="button"
                className="link"
                onClick={() => setAmount(atomsToInput(BigInt((wallet.maxSendableAll && wallet.maxSendableAll > 0 ? wallet.maxSendableAll : wallet.maxSendable))))}
              >
                Max
              </button>
            ) : undefined
          }
        >
          {(id) => (
            <div className="input-wrap">
              <input
                id={id}
                className="input big"
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                autoComplete="off"
                onChange={(e) => {
                  setError(null);
                  setAmount(e.target.value);
                }}
              />
              <span className="input-unit">{TICKER}</span>
            </div>
          )}
        </Field>
        <Field
          label="Note (optional)"
          error={error?.field === "memo" ? error.text : null}
          hint="Only you and the recipient can read it."
          right={
            <span className="hint">
              {memoBytes(memo)} / {MEMO_BYTES}
            </span>
          }
        >
          {(id) => <input id={id} className="input" value={memo} maxLength={MEMO_BYTES} onChange={(e) => setMemo(e.target.value)} />}
        </Field>
        {blocked && (
          <p className="banner amber" role="status">
            {blocked}
          </p>
        )}
        <div className="actions">
          <button type="submit" className="btn primary wide" disabled={!to.trim() || !amount.trim() || checking || !!blocked}>
            {checking ? "Checking…" : "Review"}
          </button>
        </div>
      </form>
    );
  }

  return (
    <>
      <PageHead
        eyebrow={`${wallet.name} · Send`}
        title={`Send ${TICKER}`}
        lede={`${MAINNET ? `To any ${NETWORK_NAME} address.` : "To a short or a full address."} The payment is proved in this browser before it is sent, and its amount and note stay between you and the recipient.`}
      />
      <div className="split">
        <Panel title={STEP_NAMES[flow.step]} label="Payment">
          {body}
        </Panel>
        <Panel title="From this wallet">
          <dl className="facts">
            <dt>Wallet</dt>
            <dd>{wallet.name}</dd>
            <dt>Available</dt>
            <dd>{formatZka(wallet.spendable)} {TICKER}</dd>
            <dt>{(wallet.maxSendableAllTxs ?? 0) > 1 ? "Max sendable (all notes)" : "Max in one payment"}</dt>
            <dd>{formatZka(wallet.maxSendableAll && wallet.maxSendableAll > 0 ? wallet.maxSendableAll : wallet.maxSendable)} {TICKER}</dd>
            {wallet.reserved > 0 && (
              <>
                <dt>Waiting</dt>
                <dd>{formatZka(wallet.reserved)} {TICKER}</dd>
              </>
            )}
          </dl>
          <div className="panel-foot">
            <p className="hint">
              One payment at a time: while one waits for its block, the next has to wait too. Payments expire if no
              block takes them within 20 blocks, and the {TICKER} come back.
            </p>
          </div>
        </Panel>
      </div>
      {scanning && <Scanner onText={onScanned} onClose={() => setScanning(false)} />}
    </>
  );
}

function SendWorking() {
  const { state } = useWallet();
  const seconds = useElapsed(true);
  const sending = state?.busy === "sending";
  const progress = state?.sendProgress;
  const multi = !!progress && progress.total > 1;
  const pct = multi
    ? Math.min(100, Math.max(3, Math.round(((progress.step - 1 + (progress.phase === "sending" ? 0.8 : 0.35)) / progress.total) * 100)))
    : 0;
  return (
    <div className="working" role="status" aria-live="polite">
      <div className="spinner" />
      <p className="step-title">
        {multi
          ? progress.phase === "sending"
            ? `Sending transaction ${progress.step} of ${progress.total}`
            : `Proving transaction ${progress.step} of ${progress.total}`
          : sending
            ? "Handing it to the network"
            : "Proving the payment"}
      </p>
      <p className="muted">
        {multi
          ? `${pct}% · ${seconds} s elapsed · each accepted step is saved immediately`
          : sending
            ? "Almost done."
            : `A STARK proof, made in this browser · ${seconds} s`}
      </p>
      {multi && (
        <div
          style={{
            width: "100%",
            maxWidth: 320,
            height: 6,
            borderRadius: 3,
            background: "rgba(255,255,255,0.1)",
            overflow: "hidden",
            margin: "4px auto",
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: "100%",
              background: "currentColor",
              transition: "width 350ms ease",
            }}
          />
        </div>
      )}
      <ol className="progress">
        <li className="done">
          <i />
          Notes chosen and reserved
        </li>
        <li className={sending ? "done" : "now"}>
          <i />
          STARK proof
        </li>
        <li className={sending ? "now" : ""}>
          <i />
          Delivered to the network
        </li>
      </ol>
    </div>
  );
}
