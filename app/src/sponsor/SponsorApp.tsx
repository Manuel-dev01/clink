// Sponsor view, /sponsor/:showId. Follows the prize pool a sponsor locked in hold invoices
// (server/src/escrow.ts) through the show, read-only. Paying happens on the sponsor's own Fiber node
// (scripts/sponsor-pay.ts), or, opt-in, from a wallet this page runs in the browser (SponsorWallet.tsx,
// loaded only when the sponsor asks for it). The page never asks for, shows or sends a key.
// Data: the public proof (/api/shows/:id/proof), the public show state (/api/shows/:id) and /api/config.
import { useEffect, useMemo, useState } from "react";
import { getJson, type AppConfig, type StateMsg } from "../lib/api";
import { ckb, ms, short } from "../lib/format";
import {
  Check,
  Legend,
  PaperNav,
  PoolBar,
  TRANCHE_LABEL,
  escrowTotals,
  hhmmss,
  perQuestion,
  showWhen,
  sumAmount,
  type Proof,
  type QRow,
  type Seg,
  type Tranche,
} from "../proof/paper";
import { SponsorWallet } from "./SponsorWallet";

type Phase = "none" | "fund" | "live" | "wrap";

const OUTCOME: Record<Tranche["status"], string> = {
  creating: "being created",
  open: "not paid yet",
  held: "held",
  settled: "settled to the hub",
  cancelled: "refunded",
  expired: "expired, never paid",
};
const PHASE_LABEL: Record<string, string> = { lobby: "lobby", question: "answering", locked: "answers locked", reveal: "revealing", ended: "ended" };

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (key: string, text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => setCopied(key))
      .catch(() => setCopied(`${key}:failed`))
      .finally(() => setTimeout(() => setCopied(null), 2500));
  return { copied, copy };
}

export function SponsorApp({ showId }: { showId: string }) {
  const [p, setP] = useState<Proof | null>(null);
  const [state, setState] = useState<StateMsg["show"] | null>(null);
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    const load = () => {
      if (document.hidden) return;
      getJson<Proof>(`/api/shows/${showId}/proof`)
        .then((d) => {
          setP(d);
          setErr("");
        })
        .catch((e) => setErr(e.message));
      getJson<StateMsg>(`/api/shows/${showId}`)
        .then((d) => setState(d.show))
        .catch(() => {});
    };
    load();
    getJson<AppConfig>("/api/config").then(setCfg, () => {});
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [showId]);

  const rows = useMemo(() => (p ? perQuestion(p) : []), [p]);

  if (err && !p)
    return (
      <div className="pf sponsor">
        <PaperNav where="Sponsor view" />
        <p className="pf-pad pf-state bad" role="alert">
          Could not load this show: {err}
        </p>
      </div>
    );
  if (!p)
    return (
      <div className="pf sponsor">
        <PaperNav where="Sponsor view" />
        <p className="pf-pad pf-state">Loading the pool…</p>
      </div>
    );

  const s = p.show;
  const esc = p.escrow ?? [];
  const et = escrowTotals(esc);
  const status = state?.status ?? s.status;
  const phase: Phase = !esc.length ? "none" : status === "lobby" ? "fund" : status === "running" ? "live" : "wrap";
  const ok = p.payouts.filter((x) => x.status === "success");
  const paid = sumAmount(ok);
  const total = state?.total ?? rows.length;

  const chip =
    phase === "none" ? (
      <span className="sp-chip">No escrow</span>
    ) : phase === "live" ? (
      <span className="sp-chip live">● Live</span>
    ) : phase === "wrap" ? (
      et.final ? (
        <span className="sp-chip ok">✓ Settled</span>
      ) : (
        <span className="sp-chip">Settling the pool</span>
      )
    ) : state?.escrow.locked || (et.n > 0 && et.heldCount + esc.filter((t) => t.status === "settled").length === et.n) ? (
      <span className="sp-chip ok">✓ Pool locked</span>
    ) : (
      <span className="sp-chip wait">{et.heldCount ? `Locking ${et.heldCount}/${et.n}` : "Waiting for the sponsor to fund"}</span>
    );

  return (
    <div className="pf sponsor">
      <PaperNav where="Sponsor view">
        <span className="sp-title">{s.title}</span>
        {chip}
      </PaperNav>

      {phase === "none" && (
        <header className="pf-hero pf-pad">
          <div className="pf-hero-main">
            <div className="pf-eyebrow">{showWhen(s)}</div>
            <h1 className="pf-h1">{s.title}</h1>
            <p className="pf-lede">
              This show has no sponsor escrow: no hold invoices were created for it, so its prizes are paid from the hub's own channels. Every payout is still on{" "}
              <a href={`/proof/${s.id}`}>the proof page</a>.
            </p>
          </div>
        </header>
      )}

      {phase === "fund" && <Fund p={p} state={state} total={total} />}
      {phase === "live" && <Live p={p} state={state} rows={rows} total={total} paid={paid} paidCount={ok.length} />}
      {phase === "wrap" && <Wrap p={p} paid={paid} paidCount={ok.length} winners={new Set(ok.map((x) => x.pubkey)).size} total={total} />}

      {phase === "wrap" && (
        <section className="pf-sec" aria-labelledby="qq-h">
          <h2 id="qq-h" className="pf-h2">
            Question by question
          </h2>
          <QBars rows={rows} />
        </section>
      )}

      {phase === "fund" && esc.some((t) => t.status === "open" || t.status === "creating") && <HowToFund p={p} cfg={cfg} />}

      {phase !== "none" && <SponsorWallet p={p} cfg={cfg} phase={phase} />}

      {esc.length > 0 && <Terms p={p} />}

      <footer className="pf-foot pf-pad">
        <span>Read-only unless you fund from this browser. Testnet CKB: no money value, but the holds, settles and refunds are real Fiber payments.</span>
        <span className="pf-foot-end">
          <a href={`/proof/${s.id}`}>Full proof page</a>
          {err && <span>Last refresh failed: {err}</span>}
        </span>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------- before the show: the ask

function Fund({ p, state, total }: { p: Proof; state: StateMsg["show"] | null; total: number }) {
  const s = p.show;
  const esc = p.escrow;
  const et = escrowTotals(esc);
  const each = esc[0].amount;
  const cover = s.prize > 0 ? Math.floor(each / s.prize) : null;
  const heldOrSettled = esc.filter((t) => t.status === "held" || t.status === "settled").length;
  return (
    <div className="sp-split">
      <div className="sp-main">
        <div className="pf-eyebrow">The prize pool for</div>
        <h1 className="pf-h1">{s.title}</h1>
        <div className="sp-facts">
          <span>{total} questions</span>
          <span>{ckb(s.prize)} CKB per right answer</span>
          {state && <span>up to {state.maxPlayers} players</span>}
          {state && <span>{state.players} joined so far</span>}
        </div>
        <p className="pf-lede">
          Before the show, the sponsor pays one hold invoice per question to the show's hub. The payments are held, not spent, until the show ends. This page
          follows that pool, read-only: what is held, what was settled, what went back.
        </p>
        <ol className="sp-promises">
          <li>
            <span className="sp-num">i.</span>
            <span>A held payment stays locked in the sponsor → hub channel: the sponsor cannot withdraw it, and the hub only receives it when the show server reveals that question's secret.</span>
          </li>
          <li>
            <span className="sp-num">ii.</span>
            <span>At the end, a question's tranche is settled only if at least one prize for it was delivered. Every other tranche is cancelled, which returns it to the sponsor.</span>
          </li>
          <li>
            <span className="sp-num">iii.</span>
            <span>
              Every tranche and every payout is listed on the public <a href={`/proof/${s.id}`}>proof page</a>, with hashes anyone can check.
            </span>
          </li>
        </ol>
      </div>
      <aside className="sp-dark" aria-label="The pool">
        <div className="sp-dark-k">The pool</div>
        <dl className="sp-kv">
          <dt>Questions</dt>
          <dd>{et.n} tranches</dd>
          <dt>Each tranche</dt>
          <dd>{ckb(each)} CKB</dd>
          <dt>Prize per right answer</dt>
          <dd>{ckb(s.prize)} CKB</dd>
          {cover != null && (
            <>
              <dt>Each tranche covers</dt>
              <dd>
                {cover} winner{cover === 1 ? "" : "s"}
              </dd>
            </>
          )}
        </dl>
        <div className="sp-rule" />
        <div className="sp-big">
          {ckb(et.total)}
          <span>CKB</span>
        </div>
        <p className="sp-dark-p">
          The most the sponsor can be charged. A hold invoice settles for its full amount only, so a question with one winner still settles its whole tranche;
          questions nobody wins are refunded.
        </p>
        <div className="sp-progress">
          <div className="sp-progress-k">
            <b>
              {heldOrSettled} of {et.n}
            </b>{" "}
            tranches paid and held
          </div>
          <span className="sp-dots" aria-hidden>
            {esc.map((t) => (
              <span key={t.n} className={`sp-dot ${t.status}`} title={`Q${t.n + 1}: ${TRANCHE_LABEL[t.status]}`} />
            ))}
          </span>
        </div>
        <div className="sp-status" role="status">
          <span className={`sp-status-dot${heldOrSettled === et.n ? " ok" : ""}`} aria-hidden />
          {heldOrSettled === et.n ? "Pool locked: every tranche is held" : heldOrSettled ? "Payments arriving…" : "Waiting for the sponsor's payments"}
        </div>
      </aside>
    </div>
  );
}

function HowToFund({ p, cfg }: { p: Proof; cfg: AppConfig | null }) {
  const { copied, copy } = useCopy();
  const s = p.show;
  const cmd = `npx tsx scripts/sponsor-pay.ts ${location.origin} ${s.id} --port 8237`;
  return (
    <section className="pf-sec" aria-labelledby="fund-h">
      <h2 id="fund-h" className="pf-h2">
        Fund it from your own node
      </h2>
      <p className="pf-sub">Clink! never takes custody and this page never asks for a key: the sponsor pays the invoices from their own Fiber node.</p>
      <ol className="sp-steps">
        <li>
          <b>A Fiber node on CKB testnet with a channel to the show's hub</b> that can carry {ckb(escrowTotals(p.escrow).total)} CKB.
          {cfg?.hubAddr && <span className="pf-mono pf-break sp-step-mono">Hub: {cfg.hubAddr}</span>}
        </li>
        <li>
          <b>From a checkout of the Clink! repo, run the sponsor script</b>. Set <code>--port</code> to your node's RPC port (8237 is the script's default),
          and add <code>--dry-run</code> first to check the invoices without paying:
          <span className="sp-cmd">
            <code className="pf-break">{cmd}</code>
            <button className="c-btn sm dark" onClick={() => copy("cmd", cmd)}>
              {copied === "cmd" ? "Copied" : copied === "cmd:failed" ? "Select and copy" : "Copy"}
            </button>
          </span>
        </li>
        <li>
          <b>Your node checks each invoice before paying</b> (parse_invoice): testnet currency, the amount and payment hash listed below, and a description that
          names this show and its answer-key commitment H. Each payment then stays held (Inflight on your node) until the host settles or cancels it.
        </li>
      </ol>
      <div className="pf-scroll" role="region" aria-label="Hold invoices" tabIndex={0}>
        <table className="pf-table">
          <thead>
            <tr>
              <th scope="col">Q</th>
              <th scope="col" className="num">
                CKB
              </th>
              <th scope="col">Status</th>
              <th scope="col">Held at</th>
              <th scope="col">Payment hash</th>
              <th scope="col">Invoice</th>
            </tr>
          </thead>
          <tbody>
            {p.escrow.map((t) => (
              <tr key={t.n}>
                <td className="strong">{t.n + 1}</td>
                <td className="num">{ckb(t.amount)}</td>
                <td>
                  <span className={`pf-tranche ${t.status}`}>{TRANCHE_LABEL[t.status]}</span>
                </td>
                <td>{hhmmss(t.heldAt)}</td>
                <td className="pf-mono" title={t.paymentHash}>
                  {short(t.paymentHash, 6)}
                </td>
                <td className="pf-mono" title={t.invoice ?? ""}>
                  {t.invoice ? `${t.invoice.slice(0, 14)}…${t.invoice.slice(-6)}` : "–"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="pf-details">
        <summary>Full invoices and descriptions</summary>
        <ul className="pf-events">
          {p.escrow.map((t) => (
            <li key={t.n} className="pf-break">
              Q{t.n + 1}: {t.description} · {t.invoice ?? "–"}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

// ---------------------------------------------------------------- during the show

function Live({ p, state, rows, total, paid, paidCount }: { p: Proof; state: StateMsg["show"] | null; rows: QRow[]; total: number; paid: number; paidCount: number }) {
  const et = escrowTotals(p.escrow);
  const p50 = p.stats?.payouts?.latencyMs?.p50 ?? null;
  const cur = state && state.currentQ >= 0 ? state.currentQ : null;
  return (
    <div className="sp-split">
      <div className="sp-main">
        <div className="sp-head">
          <h1 className="pf-h1 sp-h1-m">
            The pool, <i>live</i>
          </h1>
          <span className="pf-sub">Each question's prizes are covered by its own {ckb(p.escrow[0].amount)} CKB tranche.</span>
        </div>
        <QBars rows={rows} current={cur} />
      </div>
      <aside className="sp-dark" aria-label="So far" aria-live="polite">
        {state && (
          <div className="sp-now">
            <span className="sp-status-dot live" aria-hidden />
            {cur != null ? `Question ${cur + 1} of ${total} · ${PHASE_LABEL[state.phase] ?? state.phase}` : "Starting"}
          </div>
        )}
        <div>
          <div className="sp-dark-k2">Prizes paid so far</div>
          <div className="sp-big gold">{ckb(paid)}</div>
          <div className="sp-dark-n">CKB to {paidCount.toLocaleString()} right answers</div>
        </div>
        <div>
          <div className="sp-dark-k2">Held in escrow</div>
          <div className="sp-mid">{ckb(et.held)}</div>
          <div className="sp-dark-n">
            CKB · {et.heldCount} of {et.n} tranches
          </div>
        </div>
        {(et.settled > 0 || et.refunded > 0) && (
          <div className="sp-pair">
            <div>
              <div className="sp-dark-k2">Settled to the hub</div>
              <div className="sp-sm">{ckb(et.settled)}</div>
            </div>
            <div>
              <div className="sp-dark-k2">Refunded</div>
              <div className="sp-sm">{ckb(et.refunded)}</div>
            </div>
          </div>
        )}
        {et.heldCount + p.escrow.filter((t) => t.status === "settled").length < et.n && (
          <p className="sp-warn">Not every tranche is held: questions whose tranche the sponsor never paid have no escrow behind them and are cancelled at the end.</p>
        )}
        <div className="sp-tiles">
          {state && (
            <div className="sp-tile">
              <b>{state.players}</b>
              <span>players in the show</span>
            </div>
          )}
          {p50 != null && (
            <div className="sp-tile">
              <b>{ms(p50)}</b>
              <span>median payout, reveal → paid</span>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- after the show: the wrap

function Wrap({ p, paid, paidCount, winners, total }: { p: Proof; paid: number; paidCount: number; winners: number; total: number }) {
  const { copied, copy } = useCopy();
  const s = p.show;
  const st = p.stats;
  const et = escrowTotals(p.escrow);
  const proofUrl = `${location.origin}/proof/${s.id}`;
  return (
    <div className="sp-split light">
      <div className="sp-main">
        <div className="pf-eyebrow">
          {s.title} {s.endedAt ? `ended at ${hhmmss(s.endedAt)}` : "has ended"}
        </div>
        <h1 className="pf-h1 sp-h1-m">
          {!et.final ? (
            <>
              Settling <i>the pool…</i>
            </>
          ) : et.refunded > 0 ? (
            <>
              {ckb(et.refunded)} CKB is <i>back with the sponsor.</i>
            </>
          ) : (
            <>
              {ckb(et.settled)} CKB <i>settled to the hub.</i>
            </>
          )}
        </h1>
        {et.final ? (
          <Check state="ok">
            Pool closed{et.closedAt ? ` at ${hhmmss(et.closedAt)}` : ""}: {p.escrow.filter((t) => t.status === "settled").length} settled,{" "}
            {p.escrow.filter((t) => t.status === "cancelled").length} refunded
            {p.escrow.some((t) => t.status === "expired") ? `, ${p.escrow.filter((t) => t.status === "expired").length} expired unpaid` : ""}
          </Check>
        ) : (
          <Check state="wait">
            {et.heldCount} tranche{et.heldCount === 1 ? "" : "s"} still held. Each is decided once the last payouts finish (at most 5 minutes after the end), then
            settled or refunded.
          </Check>
        )}
        <div className="pf-stats sp-stats">
          <div className="pf-stat">
            <div className="pf-stat-k">Locked</div>
            <div className="pf-stat-v">{ckb(et.total)}</div>
          </div>
          <div className="pf-stat">
            <div className="pf-stat-k">Prizes paid to players</div>
            <div className="pf-stat-v gold">{ckb(paid)}</div>
          </div>
          <div className="pf-stat">
            <div className="pf-stat-k">Settled to the hub</div>
            <div className="pf-stat-v">{ckb(et.settled)}</div>
          </div>
          <div className="pf-stat">
            <div className="pf-stat-k">Refunded</div>
            <div className="pf-stat-v">{ckb(et.refunded)}</div>
          </div>
        </div>
        <div className="sp-nums">
          <div>
            <b>{st.joins}</b>
            <span>people played</span>
          </div>
          {st.answers != null && (
            <div>
              <b>{Number(st.answers).toLocaleString()}</b>
              <span>answers, {total} questions</span>
            </div>
          )}
          <div>
            <b>{paidCount.toLocaleString()}</b>
            <span>payout receipts on the proof page</span>
          </div>
        </div>
      </div>
      <aside className="sp-side" aria-label="Share the proof">
        <div className="pf-eyebrow">Share the proof</div>
        <div className="sp-share">
          <div className="sp-share-img" aria-hidden />
          <div className="sp-share-body">
            <div className="sp-share-h">
              {ckb(paid)} CKB in prizes to {winners.toLocaleString()} player{winners === 1 ? "" : "s"}, <i>every payout on the record.</i>
            </div>
            <div className="sp-share-n">
              {s.title} · {location.host}/proof/{s.id}
            </div>
          </div>
        </div>
        <div className="sp-actions">
          <button className="c-btn sm dark" onClick={() => copy("proof", proofUrl)}>
            {copied === "proof" ? "Copied" : copied === "proof:failed" ? "Copy failed" : "Copy proof link"}
          </button>
          <a className="c-btn sm ghost" href={`/proof/${s.id}`}>
            Open the proof page
          </a>
        </div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- shared

function QBars({ rows, current = null }: { rows: QRow[]; current?: number | null }) {
  const withTranche = rows.filter((r) => r.tranche);
  return (
    <>
      <div className="pf-scroll" role="region" aria-label="Pool by question" tabIndex={0}>
        <table className="pf-table sp-bars">
          <thead>
            <tr>
              <th scope="col">Q</th>
              <th scope="col">Share of the tranche</th>
              <th scope="col" className="num">
                Prizes, CKB
              </th>
              <th scope="col" className="num">
                Tranche
              </th>
            </tr>
          </thead>
          <tbody>
            {withTranche.map((r) => {
              const t = r.tranche!;
              const used = Math.min(r.paid, t.amount);
              const rest = t.amount - used;
              const restKind: Seg["kind"] = t.status === "settled" ? "kept" : t.status === "held" ? "held" : t.status === "cancelled" ? "refunded" : "open";
              return (
                <tr key={r.q} className={current === r.q ? "now" : undefined} aria-current={current === r.q ? "step" : undefined}>
                  <td className="strong">Q{r.q + 1}</td>
                  <td className="sp-bar-cell">
                    <PoolBar
                      small
                      of={t.amount}
                      segs={[
                        { kind: "paid", value: used, label: "prizes" },
                        { kind: restKind, value: rest, label: OUTCOME[t.status] },
                      ]}
                    />
                  </td>
                  <td className="num strong">
                    {ckb(r.paid)}
                    <div className="pf-cell-note">
                      {r.paidCount} paid{r.payouts > r.paidCount ? `, ${r.payouts - r.paidCount} pending or failed` : ""}
                    </div>
                  </td>
                  <td className="num">
                    {ckb(t.amount)}
                    <div className="pf-cell-note">{OUTCOME[t.status]}</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Legend
        items={[
          { kind: "paid", text: "Prizes paid to players" },
          { kind: "held", text: "Held, not decided yet" },
          { kind: "kept", text: "Settled to the hub, beyond the prizes" },
          { kind: "refunded", text: "Refunded to the sponsor" },
          { kind: "open", text: "Not paid by the sponsor" },
        ]}
      />
    </>
  );
}

function Terms({ p }: { p: Proof }) {
  const esc = p.escrow;
  const et = escrowTotals(esc);
  return (
    <section className="pf-sec" aria-labelledby="terms-h">
      <h2 id="terms-h" className="pf-h2">
        What the sponsor agrees to
      </h2>
      <dl className="sp-terms">
        <dt>Amount</dt>
        <dd>
          {ckb(et.total)} CKB, in {et.n} hold invoices of {ckb(esc[0].amount)} CKB, one per question.
        </dd>
        <dt>Held</dt>
        <dd>From the sponsor's payment until the host settles or cancels it at the end of the show.</dd>
        <dt>Settled</dt>
        <dd>
          A question's whole tranche, if at least one prize for it was delivered (or may have been: still pending five minutes after the end). It moves to the
          hub's side of the sponsor → hub channel; the prizes themselves go out over the hub's player channels.
        </dd>
        <dt>Refunded</dt>
        <dd>Every other tranche is cancelled: the held payment fails back to the sponsor's node. Tranches never paid are cancelled too.</dd>
        <dt>Bound to the show</dt>
        <dd>
          Each invoice description names this show and its answer-key commitment H=<span className="pf-mono pf-break">{short(p.show.commitment, 8)}</span>.
        </dd>
        <dt>Trust</dt>
        <dd>
          The sponsor trusts the host to cancel unused tranches. The <a href={`/proof/${p.show.id}`}>proof page</a> lists each decision and its reason, and
          shows each settled tranche's preimage so anyone can check it against the payment hash.
        </dd>
      </dl>
    </section>
  );
}
