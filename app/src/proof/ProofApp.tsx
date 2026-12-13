import { useEffect, useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { getJson } from "../lib/api";
import { computeCommitment } from "../lib/commit";
import { ckb, ms, parseOutpoint, pct, short, txUrl } from "../lib/format";

interface Proof {
  show: {
    id: string;
    title: string;
    status: string;
    commitment: string;
    scheme: string;
    salt: string | null;
    questions: { text: string; choices: string[]; answer: number }[] | null;
    createdAt: number;
    startedAt: number | null;
    endedAt: number | null;
    prize: number;
    oneWay: boolean;
  };
  stats: any;
  payouts: { id: number; q: number; pubkey: string; amount: number; status: string; attempts: number; method: string | null; paymentHash: string | null; preimage: string | null; latencyMs: number | null; reason: string | null }[];
  attempts: { payout_id: number; n: number; method: string; payment_hash: string | null; status: string; error: string | null }[];
  channels: { pubkey: string; channel_id: string | null; channel_outpoint: string | null; grant_tx: string | null; close_tx: string | null; stage: string }[];
  escrow: Tranche[];
  events: { id: number; ts: number; type: string; data: any }[];
}
interface Tranche {
  n: number;
  amount: number;
  paymentHash: string;
  invoice: string | null;
  description: string;
  status: "creating" | "open" | "held" | "settled" | "cancelled" | "expired";
  decision: "settle" | "cancel" | null;
  reason: string | null;
  createdAt: number;
  heldAt: number | null;
  settledAt: number | null;
  cancelledAt: number | null;
  preimage: string | null;
}
const STATUS_LABEL: Record<Tranche["status"], string> = {
  creating: "creating",
  open: "open (not paid)",
  held: "paid, held",
  settled: "settled",
  cancelled: "cancelled",
  expired: "expired",
};
const hhmmss = (t: number | null) => (t ? new Date(t).toISOString().slice(11, 19) + " UTC" : "–");

const enc = (h: string) => ccc.bytesFrom(h);
async function preimageMatches(preimage: string, hash: string) {
  // fnn's default invoice hash is CKB's blake2b-256; sha256 is the other supported algorithm.
  if (ccc.hashCkb(enc(preimage)) === hash) return "blake2b";
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(enc(preimage)));
  return ccc.hexFrom(new Uint8Array(d)) === hash ? "sha256" : null;
}

export function ProofApp({ showId }: { showId: string }) {
  const [p, setP] = useState<Proof | null>(null);
  const [err, setErr] = useState("");
  const [verify, setVerify] = useState<null | { ok: boolean; computed: string }>(null);
  const [pre, setPre] = useState<Record<number, string | null>>({});
  const [escPre, setEscPre] = useState<Record<number, string | null>>({});

  useEffect(() => {
    const load = () => getJson<Proof>(`/api/shows/${showId}/proof`).then(setP).catch((e) => setErr(e.message));
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [showId]);

  useEffect(() => {
    if (!p) return;
    (async () => {
      const out: Record<number, string | null> = {};
      for (const po of p.payouts) if (po.preimage && po.paymentHash) out[po.id] = await preimageMatches(po.preimage, po.paymentHash);
      setPre(out);
      const esc: Record<number, string | null> = {};
      for (const t of p.escrow ?? []) if (t.preimage) esc[t.n] = await preimageMatches(t.preimage, t.paymentHash);
      setEscPre(esc);
    })();
  }, [p]);

  async function doVerify() {
    if (!p?.show.salt || !p.show.questions) return;
    const computed = await computeCommitment(p.show.questions, p.show.salt);
    setVerify({ ok: computed === p.show.commitment, computed });
  }

  if (err) return <div className="proof"><p className="err">{err}</p></div>;
  if (!p) return <div className="proof">Loading…</div>;
  const s = p.show;
  const st = p.stats;
  const keyRevealed = !!s.salt;

  return (
    <div className="proof">
      <h1>
        Proof · {s.title} <span className="pill">{s.status}</span>
      </h1>
      <p className="fine">
        Everything on this page comes from the show server's append-only log and the hub's payment records. Channel, grant and close transactions link to the CKB testnet explorer. Prizes are testnet CKB.
      </p>

      <section className="card wide">
        <h2>1. The answer key was fixed before the show</h2>
        <p>
          Commitment, published when the show was created ({new Date(s.createdAt).toUTCString()}):
        </p>
        <p className="mono break">{s.commitment}</p>
        <p className="fine">Scheme: {s.scheme}</p>
        {keyRevealed ? (
          <>
            <p>
              Salt, revealed at the end: <span className="mono break">{s.salt}</span>
            </p>
            <details>
              <summary>Answer key ({s.questions!.length} questions)</summary>
              <ol>
                {s.questions!.map((q, i) => (
                  <li key={i}>
                    {q.text} → <b>{q.choices[q.answer]}</b>
                  </li>
                ))}
              </ol>
            </details>
            <button onClick={doVerify}>Verify in this browser</button>
            {verify && (
              <p className={verify.ok ? "ok-line" : "err"}>
                {verify.ok ? "✓ Matches: the key revealed now is the one committed before the show." : `✗ Does not match. Computed ${verify.computed}`}
              </p>
            )}
          </>
        ) : (
          <p className="fine">The salt and answer key are revealed when the show ends. Then you can check them here.</p>
        )}
      </section>

      <section className="card wide">
        <h2>2. Show numbers</h2>
        <div className="stats">
          <div className="stat"><div className="stat-v">{st.joins}</div><div className="stat-k">players joined</div></div>
          <div className="stat"><div className="stat-v">{st.reachedReady} ({pct(st.readyShare)})</div><div className="stat-k">reached Ready</div></div>
          <div className="stat"><div className="stat-v">{ms(st.timeToReadyMs.p50)} / {ms(st.timeToReadyMs.p95)}</div><div className="stat-k">time to Ready p50 / p95 (first-timers)</div></div>
          <div className="stat"><div className="stat-v">{st.payouts.byStatus.success ?? 0} / {st.payouts.total}</div><div className="stat-k">payouts succeeded ({pct(st.payouts.successRate)})</div></div>
          <div className="stat"><div className="stat-v">{ms(st.payouts.latencyMs.p50)} / {ms(st.payouts.latencyMs.p95)}</div><div className="stat-k">reveal → paid, p50 / p95</div></div>
          <div className="stat"><div className="stat-v">{st.cashedOut}</div><div className="stat-k">cashed out on-chain</div></div>
        </div>
      </section>

      <section className="card wide">
        <h2>3. Every payout</h2>
        <p className="fine">
          Each prize pays an invoice the winner's own node created when they answered. The preimage comes from the player's device: the hub only learns it if the payment reached them. "✓" means the preimage hashes to the payment hash, checked in your browser.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Q</th>
                <th>Player node</th>
                <th>CKB</th>
                <th>Status</th>
                <th>Tries</th>
                <th>How</th>
                <th>Latency</th>
                <th>Payment hash</th>
                <th>Preimage</th>
              </tr>
            </thead>
            <tbody>
              {p.payouts.map((po) => (
                <tr key={po.id} className={po.status}>
                  <td>{po.q + 1}</td>
                  <td className="mono">{short(po.pubkey, 4)}</td>
                  <td>{ckb(po.amount)}</td>
                  <td title={po.reason ?? ""}>{po.status}{po.reason ? " *" : ""}</td>
                  <td>{po.attempts}</td>
                  <td>{po.method ?? "–"}</td>
                  <td>{ms(po.latencyMs)}</td>
                  <td className="mono">{short(po.paymentHash, 6)}</td>
                  <td className="mono">
                    {short(po.preimage, 6)} {po.preimage && (pre[po.id] ? <span className="ok-line">✓</span> : pre[po.id] === null ? <span className="err">✗</span> : "")}
                  </td>
                </tr>
              ))}
              {!p.payouts.length && (
                <tr>
                  <td colSpan={9} className="fine">No payouts yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {p.payouts.some((x) => x.reason) && (
          <ul className="fine">
            {p.payouts.filter((x) => x.reason).map((x) => (
              <li key={x.id}>
                Q{x.q + 1} {short(x.pubkey, 4)}: {x.reason}
              </li>
            ))}
          </ul>
        )}
        <details>
          <summary>All {p.attempts.length} payment attempts</summary>
          <ul className="mono fine">
            {p.attempts.map((a) => (
              <li key={`${a.payout_id}-${a.n}`}>
                payout {a.payout_id} try {a.n} {a.method} {a.status} {short(a.payment_hash, 6)} {a.error ?? ""}
              </li>
            ))}
          </ul>
        </details>
      </section>

      {p.escrow?.length > 0 && <EscrowSection tranches={p.escrow} commitment={s.commitment} pre={escPre} />}

      <section className="card wide">
        <h2>5. Channels on CKB testnet</h2>
        <p className="fine">
          {s.oneWay ? "One-way" : "Two-way"} channels from the hub to each player. Before opening one, the hub grants the player's wallet 162 CKB: the player's side of the channel must lock its own 100 CKB reserve and keep a valid change cell. The player keeps the grant; the reserve comes back with the winnings at cash-out.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Player node</th>
                <th>Grant tx</th>
                <th>Channel funding tx</th>
                <th>Cash-out tx</th>
                <th>Now</th>
              </tr>
            </thead>
            <tbody>
              {p.channels.map((c) => {
                const op = parseOutpoint(c.channel_outpoint);
                return (
                  <tr key={c.pubkey}>
                    <td className="mono">{short(c.pubkey, 4)}</td>
                    <td className="mono">{c.grant_tx ? <a href={txUrl(c.grant_tx)} target="_blank" rel="noreferrer">{short(c.grant_tx, 4)}</a> : "–"}</td>
                    <td className="mono">{op ? <a href={txUrl(op.txHash)} target="_blank" rel="noreferrer">{short(op.txHash, 4)}:{op.index}</a> : "–"}</td>
                    <td className="mono">{c.close_tx ? <a href={txUrl(c.close_tx)} target="_blank" rel="noreferrer">{short(c.close_tx, 4)}</a> : "–"}</td>
                    <td>{c.close_tx && c.stage !== "ready" ? "cashed out" : c.stage}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card wide">
        <h2>6. Event log</h2>
        <details>
          <summary>{p.events.length} events</summary>
          <ul className="mono fine events">
            {p.events.map((e) => (
              <li key={e.id}>
                {new Date(e.ts).toISOString().slice(11, 23)} {e.type} {JSON.stringify(e.data).slice(0, 240)}
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section className="card wide">
        <h2>Live vs mocked</h2>
        <ul>
          <li>Live on CKB testnet: the hub node, each player's browser node, channels, payouts, grants, cash-outs.</li>
          <li>Sponsor escrow: real hold invoices over a real sponsor → hub channel on testnet. In our shows we run the sponsor's node ourselves.</li>
          <li>Prizes: testnet CKB, no money value.</li>
          <li>Grading: a trusted host, made checkable by the commitment above.</li>
          <li>Bots, if any took part in a load test, are labelled as such in the show title and device mix.</li>
        </ul>
      </section>
    </div>
  );
}

function EscrowSection({ tranches, commitment, pre }: { tranches: Tranche[]; commitment: string; pre: Record<number, string | null> }) {
  const sum = (st: Tranche["status"][]) => tranches.filter((t) => st.includes(t.status)).reduce((a, t) => a + t.amount, 0);
  const bound = tranches.every((t) => t.description.includes(`H=${commitment}`));
  return (
    <section className="card wide">
      <h2>4. Sponsor escrow</h2>
      <p className="fine">
        Before the show, the sponsor paid one hold invoice per question to the hub. A held payment is locked in the sponsor → hub channel: the sponsor
        cannot spend or withdraw it, and it only moves to the hub when the host reveals the preimage, which the show server generated and kept
        secret until then. At the end the host settles the tranches of questions that paid out and cancels the rest, which returns them to the
        sponsor. The sponsor trusts the host to cancel unused tranches; this table shows which were settled and why. Each invoice description
        carries the answer-key commitment H{bound ? " (checked: all match the commitment above)" : ""}. "✓" means the preimage hashes (CKB blake2b)
        to the payment hash, checked in your browser.
      </p>
      <div className="stats">
        <div className="stat"><div className="stat-v">{ckb(sum(["open", "held", "settled", "cancelled", "expired", "creating"]))}</div><div className="stat-k">pool, CKB ({tranches.length} tranches)</div></div>
        <div className="stat"><div className="stat-v">{ckb(sum(["held"]))}</div><div className="stat-k">held now</div></div>
        <div className="stat"><div className="stat-v">{ckb(sum(["settled"]))}</div><div className="stat-k">settled to the hub</div></div>
        <div className="stat"><div className="stat-v">{ckb(sum(["cancelled"]))}</div><div className="stat-k">cancelled (refunded / never paid)</div></div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Q</th>
              <th>CKB</th>
              <th>Status</th>
              <th>Held at</th>
              <th>Settled / cancelled at</th>
              <th>Payment hash</th>
              <th>Preimage</th>
              <th>Why</th>
            </tr>
          </thead>
          <tbody>
            {tranches.map((t) => (
              <tr key={t.n}>
                <td>{t.n + 1}</td>
                <td>{ckb(t.amount)}</td>
                <td className={`escrow-st ${t.status}`}>{STATUS_LABEL[t.status]}</td>
                <td>{hhmmss(t.heldAt)}</td>
                <td>{hhmmss(t.settledAt ?? t.cancelledAt)}</td>
                <td className="mono" title={t.paymentHash}>{short(t.paymentHash, 6)}</td>
                <td className="mono" title={t.preimage ?? "secret until settled"}>
                  {t.preimage ? short(t.preimage, 6) : "secret"} {t.preimage && (pre[t.n] ? <span className="ok-line">✓</span> : pre[t.n] === null ? <span className="err">✗</span> : "")}
                </td>
                <td className="fine">{t.reason ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary>Invoices</summary>
        <ul className="mono fine">
          {tranches.map((t) => (
            <li key={t.n} className="break">
              Q{t.n + 1}: {t.description} · {t.invoice ?? "–"}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
