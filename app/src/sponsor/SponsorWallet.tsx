// "Fund from this browser" on /sponsor/:showId: an opt-in alternative to scripts/sponsor-pay.ts for
// a sponsor without a Fiber node. It runs fiber-js in this tab (keystore slot "sponsor", never the
// player's "main"), opens a private channel to the show's hub, and pays the hold invoices after the
// same checks the script makes. Nothing loads or starts until the sponsor clicks; nothing is paid
// without a second, explicit click. The key never leaves this browser and is never shown.
//
// Hold invoices keep our payments (TLCs) open in this tab's channel until the host settles or
// cancels them at the end of the show. fnn force-closes a channel whose peer doesn't answer a TLC
// update within 30 s (PEER_CHANNEL_RESPONSE_TIMEOUT, docs/PAYMENTS.md), so the tab must stay open
// and awake until the pool closes: a fixed banner says so, the screen wake lock is held, and the
// browser asks before the tab is closed.
import "./sponsor-wallet.css";
import { useCallback, useEffect, useState } from "react";
import { getJson, type AppConfig } from "../lib/api";
import { hasKeys } from "../lib/keystore";
import { addrUrl, ckb, ms, parseOutpoint, short, txUrl } from "../lib/format";
import { CheckIcon, WarnIcon } from "../lib/brand";
import { envProblem, lsGet, lsSet } from "../player/env";
import { cashOut } from "../player/node";
import { Check, escrowTotals, hhmmss, sumAmount, TRANCHE_LABEL, type Proof, type Tranche } from "../proof/paper";
import { fundingPlan } from "./funding";
import {
  abandonOpen,
  checkTranche,
  myPayment,
  openToHub,
  payInvoice,
  pickChannel,
  spendable,
  type EscrowList,
  type MyPayment,
  type SponsorChannel,
} from "./sponsorNode";
import { SPONSOR_SLOT, useKeepAwake, useSponsorLock, useSponsorNode, type SponsorWalletState } from "./useSponsorWallet";

export const FAUCET_URL = "https://faucet.nervos.org";
const mark = (showId: string) => `clink-sponsor-show:${showId}`;
const SENT = ["Created", "Inflight", "Success"];

type Phase = "fund" | "live" | "wrap";

export function SponsorWallet({ p, cfg, phase }: { p: Proof; cfg: AppConfig | null; phase: Phase }) {
  const showId = p.show.id;
  const problem = envProblem();
  // Started for this show before (a reload mid-show): start again at once, so the node is back
  // within fnn's 30 s window. Starting is not paying: payments always need a click.
  const [want, setWant] = useState(() => lsGet(mark(showId)) === "1");
  const [hasWallet, setHasWallet] = useState<boolean | null>(null);
  useEffect(() => {
    hasKeys(SPONSOR_SLOT).then(setHasWallet, () => setHasWallet(false));
  }, []);
  const lock = useSponsorLock(want && !problem);
  const w = useSponsorNode(want && !problem && lock === "held", cfg);

  const start = () => {
    lsSet(mark(showId), "1");
    setWant(true);
  };

  if (!want) {
    if (phase !== "fund" && !hasWallet) return null;
    return (
      <section className="pf-sec" aria-labelledby="sw-h">
        <h2 id="sw-h" className="pf-h2">
          {phase === "fund" ? "No node? Fund it from this browser" : "Sponsor wallet in this browser"}
        </h2>
        {phase === "fund" ? (
          <p className="pf-sub">
            This page can run a Fiber node in this tab, with a new testnet wallet whose key is made and kept in this browser only. You send it testnet CKB from
            the faucet, it opens a channel to the show's hub, and you pay the hold invoices from it. Nothing is paid until you press the pay button.
          </p>
        ) : (
          <p className="pf-sub">This browser has a sponsor wallet. Open it to follow its held payments or, once the pool has closed, withdraw from its channel.</p>
        )}
        <Caveat />
        {problem ? (
          <p className="sw-err" role="alert">
            {problem.title}. {problem.detail}
          </p>
        ) : (
          <div className="sw-actions">
            <button className="c-btn dark" onClick={start}>
              {phase === "fund" ? "Fund from this browser" : "Open the sponsor wallet"}
            </button>
            <span className="pf-mute sw-small">Loads the Fiber node (about 16 MB, once).</span>
          </div>
        )}
      </section>
    );
  }

  let body: React.ReactNode;
  if (problem)
    body = (
      <p className="sw-err" role="alert">
        {problem.title}. {problem.detail}
      </p>
    );
  else if (lock === "busy")
    body = (
      <p className="sw-note" role="status">
        The sponsor wallet is open in another tab. Use that one: two tabs can't run the same wallet. This tab takes over by itself when the other closes.
      </p>
    );
  else if (w.boot === "error")
    body = (
      <div className="sw-err" role="alert">
        <p>The wallet couldn't start: {w.bootError}</p>
        <button className="c-btn sm dark" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    );
  else if (w.boot !== "up" || !w.node || !w.cfg || w.reserve == null)
    body = (
      <p className="sw-note" role="status">
        <span className="sw-spin" aria-hidden /> Starting the wallet: loading the Fiber node and opening this browser's keystore…
      </p>
    );
  else body = <Panel p={p} w={w as Ready} />;

  return (
    <section className="pf-sec sw" aria-labelledby="sw-h">
      <div className="pf-sec-head">
        <h2 id="sw-h" className="pf-h2">
          Sponsor wallet, this browser
        </h2>
        <span className="pf-tag">TESTNET ONLY</span>
      </div>
      {body}
    </section>
  );
}

type Ready = SponsorWalletState & { node: NonNullable<SponsorWalletState["node"]>; cfg: AppConfig; reserve: number };

function Caveat() {
  return (
    <div className="sw-caveat">
      <WarnIcon size={18} colour="var(--pf-bad)" />
      <p>
        <b>This tab must stay open, awake and in front until the pool closes.</b> The payments stay held in this browser's channel until the host settles or
        refunds them at the end of the show. If the tab is closed or asleep at that moment, the hub force-closes the channel after 30 s, and the funds in it
        stay locked on-chain for the channel's safety delay before they come back to this wallet.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- the running wallet

interface PayResult {
  stage: "checking" | "refused" | "sending" | "sent" | "error";
  detail?: string;
}

function Panel({ p, w }: { p: Proof; w: Ready }) {
  const { node, cfg } = w;
  const showId = p.show.id;
  const esc = p.escrow;
  const [mine, setMine] = useState<Record<string, MyPayment | null>>({});
  const [results, setResults] = useState<Record<number, PayResult>>({});
  const [paying, setPaying] = useState(false);
  const [opening, setOpening] = useState(false);
  const [err, setErr] = useState("");

  // Our own node's view of each tranche payment (what it sent, held, settled or got back).
  const readMine = useCallback(async () => {
    const out: Record<string, MyPayment | null> = {};
    for (const t of esc) out[t.paymentHash] = await myPayment(node, t.paymentHash);
    setMine(out);
  }, [esc, node]);
  useEffect(() => {
    readMine();
    const id = setInterval(readMine, 4000);
    return () => clearInterval(id);
  }, [readMine]);

  const chans = w.channels ?? [];
  const ch = pickChannel(chans);
  const pending = chans.find((c) => !c.closed && c.state !== "ChannelReady" && c.state !== "ShuttingDown");
  const ready = chans.filter((c) => c.state === "ChannelReady");
  const canSend = spendable(chans);
  const sentByMe = (t: Tranche) => SENT.includes(mine[t.paymentHash]?.status ?? "");
  const toPayList = esc.filter((t) => (t.status === "open" || t.status === "creating") && !sentByMe(t));
  const toPay = sumAmount(toPayList);
  const plan = fundingPlan(Math.max(0, toPay - canSend), w.reserve, cfg.hubAcceptMin);
  const needOpen = plan.pool > 0;
  const funded = w.onchain != null && w.onchain >= BigInt(plan.need);
  const heldHere = esc.filter((t) => ["Created", "Inflight"].includes(mine[t.paymentHash]?.status ?? ""));
  const holding = heldHere.length > 0 || chans.some((c) => !c.closed && c.offered > 0);
  const et = escrowTotals(esc);
  const awake = useKeepAwake(holding);
  const hubUp = w.hubLink === "up";

  async function open() {
    setOpening(true);
    setErr("");
    try {
      await openToHub(node, cfg.hubPubkey, plan.funding);
      await w.refresh();
    } catch (e) {
      setErr(`Couldn't open the channel: ${(e as Error).message}`);
    }
    setOpening(false);
  }

  async function pay() {
    setPaying(true);
    setErr("");
    const set = (n: number, r: PayResult) => setResults((x) => ({ ...x, [n]: r }));
    try {
      // The same list scripts/sponsor-pay.ts reads, fetched fresh.
      const list = await getJson<EscrowList>(`/api/shows/${showId}/escrow`);
      if (list.showId !== showId || list.commitment !== p.show.commitment) throw new Error("the server's escrow list doesn't match this show");
      for (const t of list.tranches) {
        if (t.status !== "open" || !t.invoice) continue;
        const prev = await myPayment(node, t.paymentHash);
        if (prev && prev.status !== "Failed") continue; // already sent from here: never twice
        set(t.n, { stage: "checking" });
        let problems: string[];
        try {
          problems = await checkTranche(node, showId, list.commitment, cfg.hubPubkey, t);
        } catch (e) {
          problems = [`parse_invoice: ${(e as Error).message}`];
        }
        if (problems.length) {
          set(t.n, { stage: "refused", detail: problems.join(", ") });
          continue;
        }
        set(t.n, { stage: "sending" });
        try {
          const r = await payInvoice(node, t.invoice);
          set(t.n, { stage: r.status === "Failed" ? "error" : "sent", detail: r.error ?? r.status });
        } catch (e) {
          set(t.n, { stage: "error", detail: (e as Error).message });
        }
      }
    } catch (e) {
      setErr((e as Error).message);
    }
    setPaying(false);
    readMine();
    w.refresh();
  }

  return (
    <>
      <ol className="sw-steps">
        <Step n={1} title="Your sponsor wallet" done={!needOpen || funded || !!pending}>
          <Address w={w} />
          {toPay === 0 && !holding ? (
            <p className="sw-p">{et.n && esc.every((t) => t.status !== "open" && t.status !== "creating") ? "Every tranche is already paid or closed: nothing to fund." : "Nothing left to pay from this wallet."}</p>
          ) : needOpen && !pending ? (
            <>
              <dl className="sw-kv">
                <dt>Pool still to pay</dt>
                <dd>{ckb(toPay)} CKB</dd>
                {canSend > 0 && (
                  <>
                    <dt>Your channel can already send</dt>
                    <dd>−{ckb(canSend)} CKB</dd>
                  </>
                )}
                {plan.raisedForAccept && (
                  <>
                    <dt>Raised to the hub's minimum</dt>
                    <dd>{ckb(plan.spendable)} CKB</dd>
                  </>
                )}
                <dt>Channel reserve, back when you close</dt>
                <dd>{ckb(plan.reserve)} CKB</dd>
                <dt>Change cell, stays in this wallet</dt>
                <dd>{ckb(plan.change)} CKB</dd>
                <dt>Fee headroom</dt>
                <dd>{ckb(plan.fee)} CKB</dd>
                <dt className="sw-kv-total">Needed on-chain</dt>
                <dd className="sw-kv-total">{ckb(plan.need)} CKB</dd>
              </dl>
              {plan.raisedForAccept && (
                <p className="sw-small pf-mute">
                  The hub accepts a channel only if it carries at least {ckb(plan.acceptMin)} CKB beyond the opener's reserve, so the channel is bigger than the
                  pool. The rest stays yours and comes back when you close it.
                </p>
              )}
              {funded ? (
                <Check state="ok">On-chain: {ckb(w.onchain)} CKB, enough to open the channel.</Check>
              ) : (
                <Check state="wait">
                  On-chain: {w.onchain == null ? "reading…" : `${ckb(w.onchain)} CKB`}. Send at least {w.onchain == null ? ckb(plan.need) : ckb(Number(BigInt(plan.need) - w.onchain))} CKB more
                  to the address above, e.g. from the{" "}
                  <a href={FAUCET_URL} target="_blank" rel="noreferrer">
                    Nervos testnet faucet
                  </a>
                  . Checked every 10 s.
                </Check>
              )}
            </>
          ) : (
            <p className="sw-p">On-chain: {w.onchain == null ? "reading…" : `${ckb(w.onchain)} CKB`}.</p>
          )}
        </Step>

        <Step n={2} title="Channel to the show's hub" done={!needOpen && ready.length > 0}>
          <HubState w={w} />
          <ChannelBox ch={pending ?? ch} canSend={canSend} w={w} />
          {needOpen && !pending && (
            <div className="sw-actions">
              <button className="c-btn dark" disabled={!funded || !hubUp || opening} onClick={open}>
                {opening ? "Opening…" : `Open a ${ckb(plan.funding)} CKB channel to the hub`}
              </button>
              <span className="sw-small pf-mute">
                Private channel, funded from this wallet: {ckb(plan.spendable)} CKB to spend + {ckb(plan.reserve)} CKB reserve. Confirmed on-chain in about a minute.
              </span>
            </div>
          )}
        </Step>

        <Step n={3} title="Lock the pool" done={et.n > 0 && esc.every((t) => t.status !== "open" && t.status !== "creating")}>
          <Caveat />
          <TrancheTable esc={esc} mine={mine} results={results} />
          {toPayList.length > 0 && (
            <div className="sw-actions">
              <button className="c-btn" disabled={paying || !hubUp || ready.length === 0 || canSend < toPay} onClick={pay}>
                {paying ? "Paying…" : `Pay ${toPayList.length} hold invoice${toPayList.length === 1 ? "" : "s"} · ${ckb(toPay)} CKB`}
              </button>
              <span className="sw-small pf-mute">
                {ready.length === 0
                  ? "Needs the channel first."
                  : canSend < toPay
                    ? `The channel can send ${ckb(canSend)} CKB; the pool needs ${ckb(toPay)}.`
                    : "Each invoice is checked first: testnet, exact amount and payment hash, this show and its commitment H, payable to the hub."}
              </span>
            </div>
          )}
        </Step>

        <Step n={4} title="Withdraw when the pool closes" done={!!ch?.closed && !ch.forced}>
          <Withdraw w={w} ch={ch} poolClosed={et.final} holding={holding} />
        </Step>
      </ol>
      {err && (
        <p className="sw-err" role="alert">
          {err}
        </p>
      )}
      {holding && (
        <>
          <div className="sw-banner-space" aria-hidden />
          <div className="sw-banner" role="status">
            <WarnIcon size={20} colour="var(--gold)" />
            <div>
              <b>Keep this tab open and in front until the pool closes.</b>{" "}
              {heldHere.length || "Some"} payment{heldHere.length === 1 ? " is" : "s are"} held in this browser's channel. If the tab closes or sleeps when the host
              settles or refunds them, the hub force-closes the channel after 30 s.{" "}
              <span className="sw-banner-n">
                {awake === "on"
                  ? "Screen kept awake."
                  : awake === "unsupported"
                    ? "This browser can't keep the screen awake: stop it from sleeping."
                    : awake === "refused"
                      ? "The browser refused to keep the screen awake: stop it from sleeping."
                      : "Keeping the screen awake…"}{" "}
                {hubUp ? "Linked to the hub." : "Reconnecting to the hub…"}
              </span>
            </div>
          </div>
        </>
      )}
    </>
  );
}

function Step({ n, title, done, children }: { n: number; title: string; done: boolean; children: React.ReactNode }) {
  return (
    <li className={`sw-step${done ? " done" : ""}`}>
      <div className="sw-step-h">
        <span className="sw-step-n" aria-hidden>
          {done ? <CheckIcon size={14} /> : n}
        </span>
        <h3 className="sw-step-t">
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </h3>
      </div>
      <div className="sw-step-b">{children}</div>
    </li>
  );
}

function Address({ w }: { w: Ready }) {
  const [copied, setCopied] = useState<"" | "ok" | "fail">("");
  const addr = w.node.address;
  return (
    <div className="sw-addr">
      <div className="sw-small pf-mute">{w.fresh ? "New wallet, made in this browser just now." : "This browser's sponsor wallet."} CKB testnet address:</div>
      <code className="pf-mono-ink pf-break">{addr}</code>
      <div className="sw-actions">
        <button
          className="c-btn sm dark"
          onClick={() =>
            navigator.clipboard
              ?.writeText(addr)
              .then(() => setCopied("ok"))
              .catch(() => setCopied("fail")) ?? setCopied("fail")
          }
        >
          <span aria-live="polite">{copied === "ok" ? "Copied" : copied === "fail" ? "Select and copy" : "Copy address"}</span>
        </button>
        <a className="c-btn sm ghost" href={addrUrl(addr)} target="_blank" rel="noreferrer">
          On the explorer
        </a>
      </div>
      <p className="sw-small pf-mute">
        Its key stays in this browser's storage: it is never shown, exported or sent anywhere. Clearing this site's data deletes the wallet and anything in it.
      </p>
    </div>
  );
}

function HubState({ w }: { w: Ready }) {
  if (w.hubLink === "up") return null;
  return (
    <p className="sw-note" role="status">
      <span className="sw-spin" aria-hidden /> {w.hubLink === "down" ? "Reconnecting to the show's hub… (retrying every 5 s)" : "Connecting to the show's hub…"}
    </p>
  );
}

const OPEN_STEP: Record<string, string> = {
  NegotiatingFunding: "Agreeing the channel with the hub",
  CollaboratingFundingTx: "Building the funding transaction",
  SigningCommitment: "Signing the first commitment",
  AwaitingTxSignatures: "Signing the funding transaction",
  AwaitingChannelReady: "Funding transaction sent: waiting for it on-chain",
  ChannelReady: "Ready",
  ShuttingDown: "Closing",
  Closed: "Closed",
};
const ORDER = ["NegotiatingFunding", "CollaboratingFundingTx", "SigningCommitment", "AwaitingTxSignatures", "AwaitingChannelReady", "ChannelReady"];

function useNow(on: boolean) {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setT(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return t;
}

function ChannelBox({ ch, canSend, w }: { ch: SponsorChannel | null; canSend: number; w: Ready }) {
  const opening = !!ch && !ch.closed && ORDER.indexOf(ch.state) >= 0 && ch.state !== "ChannelReady";
  const now = useNow(opening);
  const [busy, setBusy] = useState(false);
  if (w.channels === undefined) return <p className="sw-p">Reading this wallet's channels…</p>;
  if (!ch) return <p className="sw-p">No channel with the hub yet.</p>;
  const funding = parseOutpoint(ch.outpoint);
  if (ch.state === "ChannelReady")
    return (
      <>
        <Check state="ok">
          Channel ready: it can send {ckb(canSend)} CKB{ch.offered > 0 ? `, ${ckb(ch.offered)} CKB held in payments` : ""}.
        </Check>
        {funding && (
          <a className="sw-small" href={txUrl(funding.txHash)} target="_blank" rel="noreferrer">
            Funding transaction {short(funding.txHash)}
          </a>
        )}
      </>
    );
  if (ch.closed && ch.failure)
    return (
      <Check state="bad">
        The last open failed: {ch.failure}. You can open again{/funding/i.test(ch.failure) ? " once the balance is confirmed" : ""}.
      </Check>
    );
  if (!opening) return <p className="sw-p">Latest channel: {OPEN_STEP[ch.state] ?? ch.state}.</p>;
  const at = ORDER.indexOf(ch.state);
  const elapsed = ch.createdAt ? now - ch.createdAt : null;
  const stuck = ch.state === "NegotiatingFunding" && elapsed != null && elapsed > 60_000;
  return (
    <div className="sw-open" role="status" aria-live="polite">
      <ol className="sw-prog">
        {ORDER.slice(0, -1).map((s, i) => (
          <li key={s} className={i < at ? "done" : i === at ? "now" : ""}>
            {OPEN_STEP[s]}
          </li>
        ))}
      </ol>
      <p className="sw-small pf-mute">{elapsed != null ? `${ms(Math.max(0, elapsed))} since the open. ` : ""}On-chain confirmation usually takes about a minute.</p>
      {stuck && (
        <div className="sw-note">
          <p>The hub hasn't answered this open for over a minute. Check that this tab is linked to the hub; you can cancel this open (nothing was funded yet) and try again.</p>
          <button
            className="c-btn sm ghost"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await abandonOpen(w.node, ch.channelId).catch(() => {});
              await w.refresh();
              setBusy(false);
            }}
          >
            Cancel this open
          </button>
        </div>
      )}
    </div>
  );
}

const MY_LABEL = (m: MyPayment | null | undefined) =>
  !m ? "–" : m.status === "Success" ? "settled to the hub" : m.status === "Failed" ? (/cancel/i.test(m.error ?? "") ? "refunded" : `failed${m.error ? `: ${m.error}` : ""}`) : "sent, held by the hub";
const RESULT_LABEL: Record<PayResult["stage"], string> = { checking: "checking…", refused: "NOT paid", sending: "sending…", sent: "sent", error: "send failed" };

function TrancheTable({ esc, mine, results }: { esc: Tranche[]; mine: Record<string, MyPayment | null>; results: Record<number, PayResult> }) {
  return (
    <div className="pf-scroll" role="region" aria-label="Your tranche payments" tabIndex={0}>
      <table className="pf-table">
        <thead>
          <tr>
            <th scope="col">Q</th>
            <th scope="col" className="num">
              CKB
            </th>
            <th scope="col">This click</th>
            <th scope="col">Your node</th>
            <th scope="col">Pool (public)</th>
            <th scope="col">Held at</th>
          </tr>
        </thead>
        <tbody>
          {esc.map((t) => {
            const r = results[t.n];
            return (
              <tr key={t.n}>
                <td className="strong">{t.n + 1}</td>
                <td className="num">{ckb(t.amount)}</td>
                <td className="wrap">
                  {r ? (
                    <>
                      <span className={`pf-st ${r.stage === "sent" ? "ok" : r.stage === "refused" || r.stage === "error" ? "bad" : "mute"}`}>{RESULT_LABEL[r.stage]}</span>
                      {r.detail && r.stage !== "sent" && <div className="pf-cell-note">{r.detail}</div>}
                    </>
                  ) : (
                    "–"
                  )}
                </td>
                <td className="wrap">{MY_LABEL(mine[t.paymentHash])}</td>
                <td>
                  <span className={`pf-tranche ${t.status}`}>{TRANCHE_LABEL[t.status]}</span>
                </td>
                <td>{hhmmss(t.heldAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Withdraw({ w, ch, poolClosed, holding }: { w: Ready; ch: SponsorChannel | null; poolClosed: boolean; holding: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!ch) return <p className="sw-p">Nothing to withdraw: no channel.</p>;
  if (ch.closeTx && ch.forced)
    return (
      <Check state="bad">
        The channel was force-closed (close tx{" "}
        <a href={txUrl(ch.closeTx)} target="_blank" rel="noreferrer">
          {short(ch.closeTx)}
        </a>
        ). Its funds come back to this wallet after the channel's on-chain safety delay; keep this browser's wallet.
      </Check>
    );
  if (ch.closeTx || ch.state === "ShuttingDown" || busy) {
    const confirmed = ch.state === "Closed";
    const steps = [
      { l: "Closing the channel with the hub", done: !!ch.closeTx },
      { l: "Waiting for the blockchain", done: confirmed },
      { l: "Confirmed at this wallet's address", done: confirmed },
    ];
    const active = steps.findIndex((s) => !s.done);
    return (
      <div className="sw-open" role="status" aria-live="polite">
        <ol className="sw-prog">
          {steps.map((s, i) => (
            <li key={s.l} className={s.done ? "done" : i === active ? "now" : ""}>
              {s.l}
            </li>
          ))}
        </ol>
        {!confirmed && <p className="sw-small pf-mute">Keep this tab open; it takes about a minute.</p>}
        {confirmed && <p className="sw-p">Withdrawn. On-chain balance: {w.onchain == null ? "…" : `${ckb(w.onchain)} CKB`}.</p>}
        {ch.closeTx && (
          <a className="sw-small" href={txUrl(ch.closeTx)} target="_blank" rel="noreferrer">
            Close transaction {short(ch.closeTx)}
          </a>
        )}
        {err && <p className="sw-err">{err}</p>}
      </div>
    );
  }
  if (ch.state !== "ChannelReady") return <p className="sw-p">No open channel to withdraw from.</p>;
  if (!poolClosed || holding || ch.offered > 0)
    return (
      <p className="sw-p">
        Available once every tranche is settled or refunded. The host does this at the end of the show; until then your payments are held in this channel.
      </p>
    );
  return (
    <>
      <p className="sw-p">The pool has closed. The channel holds {ckb(ch.local)} CKB of yours.</p>
      <div className="sw-actions">
        <button
          className="c-btn dark two-line"
          disabled={w.hubLink !== "up"}
          onClick={async () => {
            setBusy(true);
            setErr("");
            try {
              await cashOut({ node: w.node, hubPubkey: w.cfg.hubPubkey }, ch.channelId);
              await w.refresh();
            } catch (e) {
              setErr(`Couldn't close: ${(e as Error).message}`);
              setBusy(false);
            }
          }}
        >
          <span>Close the channel and withdraw {ckb(ch.local)} CKB</span>
          <span className="sub">Plus the {ckb(w.reserve)} CKB reserve, minus the close fee, to this wallet's address · about a minute</span>
        </button>
      </div>
      {w.hubLink !== "up" && <p className="sw-small pf-mute">A cooperative close needs the hub online. Reconnecting…</p>}
      {err && <p className="sw-err">{err}</p>}
    </>
  );
}
