import { useState } from "react";
import { TERMS, TICKER } from "../config";
import { CopyButton, Icon, PageHead, Panel, Qr } from "./components";
import { useWallet } from "./context";
import { ZokaIdRow } from "./ZokaId";

// The short address (on the mainnet, the address) is the one to share, and
// the one in the QR, as in ZKAPriv. The full one always works, also before
// the short one resolves; the mainnet calls it the full payment key.

export function Receive() {
  const { state } = useWallet();
  const [full, setFull] = useState(false);
  const wallet = state?.wallet;
  if (!wallet) return null;
  return (
    <>
      <PageHead
        eyebrow={`${wallet.name} · Receive`}
        title={`Receive ${TICKER}`}
        lede="Anyone with ZSilent, ZKAPriv or this wallet can pay this address. Sharing it does not show your balance or your payments."
      />
      <div className="split even">
        <Panel title="QR code">
          <div className="qr-panel">
            {wallet.published ? (
              <Qr text={wallet.short} label={`QR code of your ${TERMS.address}`} />
            ) : (
              <div className="banner" style={{ width: "100%" }}>
                <Icon name="light" />
                <p className="grow">
                  {wallet.publishing
                    ? `Activating your ${TERMS.address}. This takes a few seconds.`
                    : `Your ${TERMS.address} activates once the network answers. Meanwhile, share the ${TERMS.full}.`}
                </p>
              </div>
            )}
          </div>
        </Panel>
        <div className="stack" style={{ gap: 24 }}>
          {wallet.published && (
            <Panel title={TERMS.Address}>
              <div className="panel-body stack">
                <p className="address-short">{wallet.short}</p>
                <div className="actions start">
                  <CopyButton text={wallet.short} label="Copy address" />
                </div>
                <p className="hint">{`The payer's wallet turns it into the ${TERMS.full} and checks that both belong together.`}</p>
                <ZokaIdRow input={wallet.short} />
                <p className="hint">The payer's wallet shows this code before sending: read it to them to confirm it is you.</p>
              </div>
            </Panel>
          )}
          <Panel>
            <button type="button" className="disclose" onClick={() => setFull(!full)} aria-expanded={full}>
              <span className="grow">
                <span className="disclose-title">{TERMS.Full}</span>
                <span className="disclose-sub">Long, but it always works.</span>
              </span>
              <Icon name={full ? "down" : "chevron"} />
            </button>
            {full && (
              <div className="panel-body stack" style={{ borderTop: "1px solid var(--line-soft)" }}>
                <div className="address-box scroll">
                  <p className="mono">{wallet.address}</p>
                </div>
                <div className="actions start">
                  <CopyButton text={wallet.address} label={`Copy ${TERMS.full}`} />
                </div>
              </div>
            )}
          </Panel>
          <MoreAddresses />
        </div>
      </div>
    </>
  );
}

// Point 4 of the 10/11 review: another address for each person who pays.
// They cannot tell they paid the same wallet; everything adds to one balance.
function MoreAddresses() {
  const { client, state } = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  /**
   * The address just added to a wallet that had read the chain already (bug
   * bounty, 26/12/2026): it is read from now on, so if the words gave it out
   * before, what it got then appears only after reading the chain again.
   */
  const [late, setLate] = useState<number | null>(null);
  const [reading, setReading] = useState(false);
  const wallet = state?.wallet;
  if (!wallet) return null;
  const add = () => {
    setBusy(true);
    setError(null);
    const read = wallet.height > 0;
    client
      .addAddress()
      .then((next) => {
        const index = next.wallet?.extra.at(-1)?.index ?? null;
        setShown(index);
        setLate(read ? index : null);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const readAgain = () => {
    setReading(true);
    setError(null);
    client
      .readAgain()
      .then(() => setLate(null))
      .catch((e: Error) => setError(e.message))
      .finally(() => setReading(false));
  };
  const current = wallet.extra.find((a) => a.index === shown);
  return (
    <Panel
      title={`More addresses · ${wallet.extra.length} of 7`}
      action={
        <button type="button" className="btn small" onClick={add} disabled={busy || !wallet.canAddAddress}>
          {busy ? "Adding…" : "New address"}
        </button>
      }
    >
      <div className="panel-body stack">
        <p className="hint">
          Give a different address to each person who pays you: they cannot tell they paid the same wallet. Everything
          arrives in this balance. Create it before giving it out: payments to it are found from then on.
        </p>
        {wallet.extra.map((a) => (
          <div key={a.index} className="actions start" style={{ alignItems: "center" }}>
            <button type="button" className="btn small" onClick={() => setShown(shown === a.index ? null : a.index)}>
              #{a.index}
            </button>
            <span className="mono grow" style={{ overflowWrap: "anywhere" }}>
              {a.short}
            </span>
            <CopyButton text={a.short} label="Copy" small />
            {!a.published && <span className="hint">activating…</span>}
          </div>
        ))}
        {late !== null && (
          <div className="banner" role="status">
            <Icon name="light" />
            <div className="grow">
              <p>
                {`Address #${late} is read from now on. If these words gave it out before (in ZSilent, ZKAPriv or another browser), the payments it got then appear only after reading the chain again from the start, which takes a few minutes.`}
              </p>
              <div className="row">
                <button type="button" className="btn small" disabled={reading} onClick={readAgain}>
                  {reading ? "Starting…" : "Read the chain again"}
                </button>
                <button type="button" className="btn small" onClick={() => setLate(null)}>
                  Not now
                </button>
              </div>
            </div>
          </div>
        )}
        {current && (
          <>
            <div className="qr-panel">
              <Qr text={current.short} label={`QR code of address ${current.index}`} />
            </div>
            <ZokaIdRow input={current.short} label={`Zoka ID of address #${current.index}`} />
          </>
        )}
        {error && <p className="hint" role="alert">{error}</p>}
      </div>
    </Panel>
  );
}
