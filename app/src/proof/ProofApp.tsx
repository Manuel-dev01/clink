import { useEffect, useMemo, useState, type ReactNode } from "react";
import { getJson } from "../lib/api";
import { computeCommitment } from "../lib/commit";
import { ckb, ms, parseOutpoint, pct, short, txUrl } from "../lib/format";
import {
  Check,
  Legend,
  NodeCoin,
  PAYOUT_PENDING,
  PaperNav,
  PoolBar,
  TRANCHE_LABEL,
  download,
  escrowTotals,
  hhmmss,
  perQuestion,
  preimageMatches,
  showWhen,
  sumAmount,
  type CheckState,
  type Payout,
  type Proof,
  type Tranche,
} from "./paper";

const PAYOUT_LABEL: Record<string, string> = {
  success: "Paid",
  inflight: "In flight",
  waiting: "Waiting",
  queued: "Queued",
  awaiting_invoice: "Awaiting invoice",
  abandoned: "Abandoned",
  unknown: "Unknown",
};
const payoutTone = (s: string) => (s === "success" ? "ok" : s === "abandoned" || s === "unknown" ? "bad" : "mute");

/** ✓ / ✗ after a preimage: does it hash to the payment hash (checked in this browser)? */
function PreMark({ v }: { v: string | null | undefined }) {
  if (v === undefined) return null;
  return v ? (
    <span className="pf-mark ok" title={`hashes (${v}) to the payment hash`}>
      ✓<span className="sr-only"> matches the payment hash ({v})</span>
    </span>
  ) : (
    <span className="pf-mark bad" title="does not hash to the payment hash">
      ✗<span className="sr-only"> does not match the payment hash</span>
    </span>
  );
}

function ExtLink({ hash, children }: { hash: string; children: ReactNode }) {
  return (
    <a href={txUrl(hash)} target="_blank" rel="noreferrer" title={`${hash} on the CKB testnet explorer`}>
      {children}
    </a>
  );
}

export function ProofApp({ showId }: { showId: string }) {
  const [p, setP] = useState<Proof | null>(null);
  const [err, setErr] = useState("");
  const [loadedAt, setLoadedAt] = useState(0);
  const [verify, setVerify] = useState<null | { ok: boolean; computed: string }>(null);
  const [pre, setPre] = useState<Record<number, string | null>>({});
  const [escPre, setEscPre] = useState<Record<number, string | null>>({});
  const [find, setFind] = useState(() => new URLSearchParams(location.search).get("player") ?? "");

  useEffect(() => {
    const load = () =>
      getJson<Proof>(`/api/shows/${showId}/proof`)
        .then((d) => {
          setP(d);
          setErr("");
          setLoadedAt(Date.now());
        })
        .catch((e) => setErr(e.message));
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
  // Check the key as soon as it is revealed; the button below re-runs the same check.
  const salt = p?.show.salt;
  useEffect(() => {
    if (salt) void doVerify();
  }, [salt]);

  const rows = useMemo(() => (p ? perQuestion(p) : []), [p]);

  if (err && !p)
    return (
      <div className="pf proof">
        <PaperNav where="Proof page" />
        <p className="pf-pad pf-state bad" role="alert">
          {/no such show/.test(err) ? "There's no show with this code. Check the link." : `Could not load this proof: ${err}`} <a href="/">Go to the home page</a>
        </p>
      </div>
    );
  if (!p)
    return (
      <div className="pf proof">
        <PaperNav where="Proof page" />
        <p className="pf-pad pf-state">Loading the record…</p>
      </div>
    );

  const s = p.show;
  const st = p.stats;
  const bots = st.devices?.bot ?? 0;
  const keyRevealed = !!s.salt;
  const ok = p.payouts.filter((x) => x.status === "success");
  const paid = sumAmount(ok);
  const winners = new Set(ok.map((x) => x.pubkey)).size;
  const pending = p.payouts.filter((x) => PAYOUT_PENDING.includes(x.status));
  const failed = p.payouts.filter((x) => x.status === "abandoned" || x.status === "unknown");
  const preChecked = Object.values(pre);
  const esc = p.escrow ?? [];
  const et = escrowTotals(esc);
  const bound = esc.length > 0 && esc.every((t) => t.description.includes(`H=${s.commitment}`));
  const heldTimes = esc.map((t) => t.heldAt).filter((x): x is number => x != null);
  const firstHeld = heldTimes.length ? Math.min(...heldTimes) : null;

  const keyState: CheckState = !keyRevealed || !verify ? "wait" : verify.ok ? "ok" : "bad";
  const over = p.show.status === "ended" || p.show.status === "settled";
  const payState: CheckState = !p.payouts.length ? (over ? "ok" : "wait") : ok.length === p.payouts.length ? "ok" : failed.length ? "bad" : "wait";

  return (
    <div className="pf proof">
      <PaperNav where="Proof page">
        <a href="#how" className="pf-nav-link">
          How this works
        </a>
      </PaperNav>

      <header className="pf-hero pf-pad">
        <div className="pf-hero-main">
          <div className="pf-eyebrow">
            {showWhen(s)} · <span className="pf-status">{s.status}</span>
          </div>
          <h1 className="pf-h1">{s.title}</h1>
          <p className="pf-lede">
            The public record of this show: the sealed answer key, where the sponsor's pool went, and a receipt for every payout. Everything here comes from the
            show server's append-only log and the hub's payment records; channel, grant and close transactions link to the CKB testnet explorer. Prizes are
            testnet CKB.
          </p>
          {bots > 0 && (
            <p className="pf-bots">
              Test show: {bots === st.joins ? (bots === 1 ? "the only player was a test bot" : `all ${bots} players were test bots`) : `${bots} of ${st.joins} players were test bots`}. Bots are not
              people: they play in the real app, and their payouts really move over Fiber.
            </p>
          )}
          {st.returning > 0 && (
            <p className="pf-lede">
              {st.returning === 1 ? "1 player" : `${st.returning} players`} (not bots) had answered in an earlier Clink! show from the same browser.
            </p>
          )}
        </div>
        <aside className="pf-checks" aria-label="Checks">
          <Check state={keyState} big>
            {!keyRevealed
              ? "Answer key sealed until the end"
              : !verify
                ? "Checking the answer key…"
                : verify.ok
                  ? "Answer key matches"
                  : "Answer key does not match"}
          </Check>
          <Check state={payState}>
            {!p.payouts.length
              ? over
                ? "No payouts: nobody won a prize"
                : "No payouts yet"
              : ok.length === p.payouts.length
                ? p.payouts.length === 1
                  ? "The 1 payout succeeded"
                  : `All ${p.payouts.length.toLocaleString()} payouts succeeded`
                : `${ok.length.toLocaleString()} of ${p.payouts.length.toLocaleString()} payouts succeeded`}
          </Check>
          {preChecked.length > 0 && (
            <Check state={preChecked.some((v) => v === null) ? "bad" : "ok"}>
              {preChecked.filter(Boolean).length.toLocaleString()} of {preChecked.length.toLocaleString()} receipts hash to their payment hash
            </Check>
          )}
          {esc.length > 0 && (
            <Check state={et.final ? "ok" : "wait"}>
              {et.final
                ? `Pool closed: ${ckb(et.settled)} CKB to the prizes, ${ckb(et.refunded)} CKB back to the sponsor`
                : `Pool: ${et.heldCount} of ${et.n} parts held`}
            </Check>
          )}
          {esc.length > 0 && <Check state={bound ? "ok" : "bad"}>{bound ? "Every escrow invoice carries the commitment" : "An escrow invoice lacks the commitment"}</Check>}
          <div className="pf-checked">
            Last checked {hhmmss(loadedAt)} · updates every 5 s{err ? ` · last refresh failed: ${err}` : ""}
          </div>
        </aside>
      </header>

      {/* 1. commit–reveal */}
      <section className="pf-seal" aria-labelledby="seal-h">
        <h2 id="seal-h" className="sr-only">
          1. The answer key was fixed before the show
        </h2>
        <div className="pf-seal-col">
          <div className="pf-seal-k">Sealed before · {hhmmss(s.createdAt)}</div>
          <div className="pf-seal-h">The fingerprint</div>
          <p className="pf-seal-p">
            Published when the show was created ({new Date(s.createdAt).toUTCString()}). It is a hash of the answer key and a secret salt: it pins the answers
            down without giving them away.
          </p>
          <p className="pf-code pf-break">{s.commitment}</p>
          <p className="pf-seal-p small">Scheme: {s.scheme}</p>
        </div>
        <div className="pf-seal-mid" aria-live="polite">
          <span className={`pf-seal-badge ${keyState}`} aria-hidden>
            {keyState === "ok" ? "✓" : keyState === "bad" ? "✗" : "…"}
          </span>
          <span className="pf-seal-word">{keyState === "ok" ? "Match" : keyState === "bad" ? "No match" : keyRevealed ? "Checking" : "Sealed"}</span>
        </div>
        <div className="pf-seal-col">
          <div className="pf-seal-k">Opened after · {keyRevealed ? hhmmss(s.endedAt) : "at the end"}</div>
          <div className="pf-seal-h">The answer key</div>
          {keyRevealed ? (
            <>
              <p className="pf-seal-p">
                Revealed when the show ended, with the salt. Hash them again and you get the same fingerprint, so the answers could not have changed mid-show.
                The questions and answers are in the table below.
              </p>
              <p className="pf-code pf-break">
                <span className="pf-code-k">salt </span>
                {s.salt}
              </p>
              {verify && (
                <p className={`pf-code pf-break ${verify.ok ? "ok" : "bad"}`} role="status">
                  {verify.ok ? "✓ Matches: the key revealed now is the one committed before the show." : `✗ Does not match. Computed ${verify.computed}`}
                </p>
              )}
              <div className="pf-seal-actions">
                <button className="c-btn sm" onClick={doVerify}>
                  Verify in this browser
                </button>
                <button
                  className="c-link"
                  onClick={() =>
                    download(
                      `clink-${s.id}-answer-key.json`,
                      JSON.stringify({ show: s.id, commitment: s.commitment, scheme: s.scheme, salt: s.salt, questions: s.questions }, null, 2),
                      "application/json",
                    )
                  }
                >
                  Download the key (JSON)
                </button>
              </div>
            </>
          ) : (
            <p className="pf-seal-p">The salt and answer key are revealed when the show ends. Then you can check them here.</p>
          )}
        </div>
      </section>

      {/* where the pool went */}
      <section className="pf-sec" aria-labelledby="pool-h">
        <div className="pf-sec-head">
          <h2 id="pool-h" className="pf-h2">
            Where the pool went
          </h2>
          <span className="pf-sub">
            {esc.length
              ? `Sponsor escrow: ${et.n} hold invoices, one per question${firstHeld ? ` · first held ${hhmmss(firstHeld)}` : ""}`
              : "No sponsor escrow for this show: prizes came from the hub's own channels."}
          </span>
        </div>
        <div className="pf-stats">
          {esc.length > 0 && (
            <Stat k="Locked in escrow" v={ckb(et.total)} n={`CKB · ${et.n} parts of ${ckb(esc[0].amount)}`} />
          )}
          <Stat k="Paid to players" v={ckb(paid)} gold n={`CKB · ${ok.length.toLocaleString()} payouts · ${winners.toLocaleString()} players`} />
          {esc.length > 0 && <Stat k="Settled to the hub" v={ckb(et.settled)} n="CKB, from the sponsor's held payments" />}
          {esc.length > 0 && <Stat k="Refunded to the sponsor" v={ckb(et.refunded)} n="CKB, cancelled (refunded / never paid)" />}
          {esc.length > 0 && et.held > 0 && <Stat k="Held now" v={ckb(et.held)} n="CKB, paid by the sponsor, not yet decided" />}
          <Stat
            k="Still pending"
            v={ckb(sumAmount(pending))}
            n={`CKB · ${pending.length} payouts in progress${failed.length ? ` · ${failed.length} failed or unknown (${ckb(sumAmount(failed))} CKB)` : ""}`}
          />
        </div>
        {esc.length > 0 && (
          <>
            <PoolBar
              segs={[
                { kind: "settled", value: et.settled, label: "settled" },
                { kind: "held", value: et.held, label: "held" },
                { kind: "refunded", value: et.refunded, label: "refunded" },
              ]}
              of={et.total}
            />
            <Legend
              items={[
                { kind: "settled", text: `Settled to the hub ${pct(et.total ? et.settled / et.total : null)}` },
                { kind: "held", text: `Held ${pct(et.total ? et.held / et.total : null)}` },
                { kind: "refunded", text: `Refunded ${pct(et.total ? et.refunded / et.total : null)}` },
                { kind: "open", text: `Not paid by the sponsor ${pct(et.total ? (et.open + et.expired) / et.total : null)}` },
              ]}
            />
            <EscrowDetail tranches={esc} bound={bound} pre={escPre} />
          </>
        )}
      </section>

      {/* question by question */}
      {rows.length > 0 && (
        <section className="pf-sec" aria-labelledby="qq-h">
          <h2 id="qq-h" className="pf-h2">
            Question by question
          </h2>
          <p className="pf-sub">
            Right = players who answered correctly, of those who answered (from the reveal). Paid = prizes delivered for that question. Speed = median time from
            the reveal to the hub confirming the payment.{esc.length ? " Pool share = that question's escrow part and what happened to it." : ""}
            {!keyRevealed ? " Questions and answers appear when the key is revealed." : ""}
          </p>
          <div className="pf-scroll" role="region" aria-label="Question by question" tabIndex={0}>
            <table className="pf-table">
              <thead>
                <tr>
                  <th scope="col">Q</th>
                  <th scope="col">Question</th>
                  <th scope="col">Answer</th>
                  <th scope="col" className="num">
                    Right
                  </th>
                  <th scope="col" className="num">
                    Paid, CKB
                  </th>
                  <th scope="col" className="num">
                    Median speed
                  </th>
                  {esc.length > 0 && (
                    <th scope="col" className="num">
                      Pool share, CKB
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.q}>
                    <td className="strong">{r.q + 1}</td>
                    <td className="wrap">{r.text ?? <span className="pf-mute">sealed</span>}</td>
                    <td className="strong wrap">{r.answer ?? "–"}</td>
                    <td className="num">{r.winners == null ? "–" : r.answered == null ? r.winners : `${r.winners} of ${r.answered}`}</td>
                    <td className="num strong">
                      {ckb(r.paid)}
                      {r.payouts > r.paidCount && <div className="pf-cell-note">{r.payouts - r.paidCount} not paid</div>}
                    </td>
                    <td className="num">{ms(r.p50)}</td>
                    {esc.length > 0 && (
                      <td className="num">
                        {r.tranche ? (
                          <>
                            {ckb(r.tranche.amount)}
                            <div className="pf-cell-note">{r.tranche.status === "cancelled" ? "refunded" : TRANCHE_LABEL[r.tranche.status]}</div>
                          </>
                        ) : (
                          "–"
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td />
                  <td>Total</td>
                  <td />
                  <td className="num">{rows.some((r) => r.winners != null) ? rows.reduce((a, r) => a + (r.winners ?? 0), 0).toLocaleString() : "–"}</td>
                  <td className="num">{ckb(paid)}</td>
                  <td className="num">{ms(st.payouts.latencyMs.p50)}</td>
                  {esc.length > 0 && <td className="num">{ckb(et.refunded)} refunded</td>}
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      )}

      {/* show numbers */}
      <section className="pf-sec" aria-labelledby="nums-h">
        <h2 id="nums-h" className="pf-h2">
          Show numbers
        </h2>
        <div className="pf-stats small">
          <Stat k="Players joined" v={String(st.joins)} />
          <Stat k="Reached Ready" v={`${st.reachedReady}`} n={pct(st.readyShare)} />
          <Stat k="Time to Ready, p50 / p95" v={`${ms(st.timeToReadyMs.p50)} / ${ms(st.timeToReadyMs.p95)}`} n="first-timers" />
          <Stat k="Answers" v={String(st.answers ?? "–")} n={st.answers != null ? `${st.correct} right` : undefined} />
          <Stat k="Payouts succeeded" v={`${st.payouts.byStatus.success ?? 0} / ${st.payouts.total}`} n={pct(st.payouts.successRate)} />
          <Stat k="Reveal → paid, p50 / p95" v={`${ms(st.payouts.latencyMs.p50)} / ${ms(st.payouts.latencyMs.p95)}`} />
          <Stat k="Cashed out on-chain" v={String(st.cashedOut)} />
        </div>
      </section>

      <Payouts p={p} pre={pre} find={find} setFind={setFind} />

      {/* channels */}
      <section className="pf-sec" aria-labelledby="ch-h">
        <h2 id="ch-h" className="pf-h2">
          Channels on CKB testnet
        </h2>
        <p className="pf-sub">
          {s.oneWay ? "One-way" : "Two-way"} channels from the hub to each player. Before opening one, the hub grants the player's wallet 162 CKB: the player's
          side of the channel must lock its own 100 CKB reserve and keep a valid change cell. The player keeps the grant; the reserve comes back with the
          winnings at cash-out.
        </p>
        <div className="pf-scroll" role="region" aria-label="Channels" tabIndex={0}>
          <table className="pf-table">
            <thead>
              <tr>
                <th scope="col">Player node</th>
                <th scope="col">Grant tx</th>
                <th scope="col">Channel funding tx</th>
                <th scope="col">Cash-out tx</th>
                <th scope="col">Now</th>
              </tr>
            </thead>
            <tbody>
              {p.channels.map((c) => {
                const op = parseOutpoint(c.channel_outpoint);
                return (
                  <tr key={c.pubkey}>
                    <td>
                      <NodeCoin pubkey={c.pubkey} label={short(c.pubkey, 4)} />
                    </td>
                    <td className="pf-mono">{c.grant_tx ? <ExtLink hash={c.grant_tx}>{short(c.grant_tx, 4)}</ExtLink> : "–"}</td>
                    <td className="pf-mono">
                      {op ? (
                        <ExtLink hash={op.txHash}>
                          {short(op.txHash, 4)}:{op.index}
                        </ExtLink>
                      ) : (
                        "–"
                      )}
                    </td>
                    <td className="pf-mono">{c.close_tx ? <ExtLink hash={c.close_tx}>{short(c.close_tx, 4)}</ExtLink> : "–"}</td>
                    <td>{c.close_tx && c.stage !== "ready" ? "cashed out" : c.stage}</td>
                  </tr>
                );
              })}
              {!p.channels.length && (
                <tr>
                  <td colSpan={5} className="pf-mute">
                    No players yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* event log */}
      <section className="pf-sec" aria-labelledby="ev-h">
        <h2 id="ev-h" className="pf-h2">
          Event log
        </h2>
        <details className="pf-details">
          <summary>{p.events.length.toLocaleString()} events, append-only</summary>
          <ul className="pf-events">
            {p.events.map((e) => (
              <li key={e.id}>
                <span className="pf-mute">{new Date(e.ts).toISOString().slice(11, 23)}</span> <b>{e.type}</b> {JSON.stringify(e.data).slice(0, 240)}
              </li>
            ))}
          </ul>
        </details>
      </section>

      {/* how it works */}
      <section id="how" className="pf-how"aria-labelledby="how-h">
        <div className="pf-how-head">
          <div className="pf-eyebrow">The technical version</div>
          <h2 id="how-h" className="pf-h2">
            How a prize lands in a second
          </h2>
        </div>
        <div className="pf-how-list">
          <details className="pf-details" open>
            <summary>Prize channels</summary>
            <p>
              Each player's browser runs a Fiber node. The hub opens a {s.oneWay ? "one-way" : "two-way"} channel to it on CKB testnet (one on-chain
              transaction, after a 162 CKB grant that lets the player's side lock its 100 CKB reserve). After that, each prize is an off-chain payment inside
              the channel, so it does not wait for a block.
            </p>
          </details>
          <details className="pf-details">
            <summary>Receipts and the ✓</summary>
            <p>
              Each prize pays an invoice the winner's own node created when they answered. The preimage comes from the player's device: the hub only learns it
              if the payment reached them. "✓" means the preimage hashes to the payment hash, checked in your browser.
            </p>
          </details>
          <details className="pf-details">
            <summary>Escrow and refunds</summary>
            <p>
              Before the show, the sponsor pays one hold invoice per question to the hub. A held payment is locked in the sponsor → hub channel: the sponsor
              cannot spend or withdraw it, and it only moves to the hub when the host reveals the preimage, which the show server generated and kept secret
              until then. At the end the host settles the parts of questions that paid out and cancels the rest, which returns them to the sponsor. A hold
              invoice settles for its full amount, so a question with one winner settles its whole part. The sponsor trusts the host to cancel unused
              parts; the escrow table shows which were settled and why. Each invoice description carries the answer-key commitment H, and a settled
              part's preimage is checked (CKB blake2b) against its payment hash in your browser.
            </p>
          </details>
          <details className="pf-details">
            <summary>Failed and pending payouts</summary>
            <p>
              A payout that fails is retried: first with a fresh invoice from the player's node, then by keysend. Its status, number of tries and the reason are listed in the payout table, and every
              attempt is in "All payment attempts". Cash-out closes the player's channel on-chain and moves the balance to their own address; the cash-out
              transaction is in the channel table.
            </p>
          </details>
          <details className="pf-details">
            <summary>What's real here</summary>
            <ul>
              <li>Live on CKB testnet: the hub node, each player's browser node, channels, payouts, grants, cash-outs.</li>
              <li>Sponsor escrow: real hold invoices over a real sponsor → hub channel on testnet. In our shows we run the sponsor's node ourselves.</li>
              <li>Prizes: testnet CKB, no money value.</li>
              <li>Grading: a trusted host, made checkable by the commitment above.</li>
              <li>Players: if any were our test bots, the top of this page says how many.</li>
            </ul>
          </details>
        </div>
      </section>

      <footer className="pf-foot pf-pad">
        <span>Testnet prizes: no money value, but every payout above really moved over Fiber.</span>
        <span className="pf-foot-end">
          {esc.length > 0 && <a href={`/sponsor/${s.id}`}>Sponsor view</a>}
          <span className="pf-mono">
            {location.host}/proof/{s.id}
          </span>
        </span>
      </footer>
    </div>
  );
}

function Stat({ k, v, n, gold = false }: { k: string; v: string; n?: string; gold?: boolean }) {
  return (
    <div className="pf-stat">
      <div className="pf-stat-k">{k}</div>
      <div className={`pf-stat-v${gold ? " gold" : ""}`}>{v}</div>
      {n && <div className="pf-stat-n">{n}</div>}
    </div>
  );
}

function EscrowDetail({ tranches, bound, pre }: { tranches: Tranche[]; bound: boolean; pre: Record<number, string | null> }) {
  return (
    <>
      <h3 className="pf-h3">Every part</h3>
      <p className="pf-sub">
        Status mirrors the hub's invoice: open (not paid), paid and held, settled to the hub, or cancelled (refunded to the sponsor, or never paid). Each invoice
        description carries the answer-key commitment H{bound ? " (checked: all match the commitment above)" : ""}. The preimage stays secret until the part is
        settled; "✓" means it hashes (CKB blake2b) to the payment hash, checked in your browser.
      </p>
      <div className="pf-scroll" role="region" aria-label="Escrow parts" tabIndex={0}>
        <table className="pf-table">
          <thead>
            <tr>
              <th scope="col">Q</th>
              <th scope="col" className="num">
                CKB
              </th>
              <th scope="col">Status</th>
              <th scope="col">Held at</th>
              <th scope="col">Settled / cancelled at</th>
              <th scope="col">Payment hash</th>
              <th scope="col">Preimage</th>
              <th scope="col">Why</th>
            </tr>
          </thead>
          <tbody>
            {tranches.map((t) => (
              <tr key={t.n}>
                <td className="strong">{t.n + 1}</td>
                <td className="num">{ckb(t.amount)}</td>
                <td>
                  <span className={`pf-tranche ${t.status}`}>{TRANCHE_LABEL[t.status]}</span>
                </td>
                <td>{hhmmss(t.heldAt)}</td>
                <td>{hhmmss(t.settledAt ?? t.cancelledAt)}</td>
                <td className="pf-mono" title={t.paymentHash}>
                  {short(t.paymentHash, 6)}
                </td>
                <td className="pf-mono" title={t.preimage ?? "secret until settled"}>
                  {t.preimage ? short(t.preimage, 6) : "secret"} {t.preimage && <PreMark v={pre[t.n]} />}
                </td>
                <td className="wrap small">{t.reason ?? "–"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="pf-details">
        <summary>Invoices</summary>
        <ul className="pf-events">
          {tranches.map((t) => (
            <li key={t.n} className="pf-break">
              Q{t.n + 1}: {t.description} · {t.invoice ?? "–"}
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}

function Payouts({ p, pre, find, setFind }: { p: Proof; pre: Record<number, string | null>; find: string; setFind: (v: string) => void }) {
  const f = find.trim().toLowerCase().replace(/^q(?=\d+$)/, "");
  // A bare number (or "Q3") is a question; anything else matches a node pubkey or payment hash.
  const shown = !f
    ? p.payouts
    : /^\d+$/.test(f)
      ? p.payouts.filter((x) => x.q + 1 === Number(f))
      : p.payouts.filter((x) => x.pubkey.toLowerCase().includes(f) || (x.paymentHash ?? "").toLowerCase().includes(f));
  const nodes = new Set(shown.map((x) => x.pubkey));
  const one = f && nodes.size === 1 ? shown : null;

  function csv() {
    const head = ["payout_id", "q", "player_node", "amount_ckb", "status", "tries", "method", "latency_ms", "payment_hash", "preimage", "preimage_check", "reason"];
    const cell = (v: unknown) => {
      const s = v == null ? "" : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = p.payouts.map((x: Payout) =>
      [x.id, x.q + 1, x.pubkey, x.amount / 1e8, x.status, x.attempts, x.method, x.latencyMs, x.paymentHash, x.preimage, !x.preimage || pre[x.id] === undefined ? "" : (pre[x.id] ?? "no match"), x.reason]
        .map(cell)
        .join(","),
    );
    download(`clink-${p.show.id}-payouts.csv`, [head.join(","), ...lines].join("\n"), "text/csv");
  }

  return (
    <section className="pf-sec" aria-labelledby="po-h">
      <div className="pf-sec-head">
        <h2 id="po-h" className="pf-h2">
          Every payout
        </h2>
        <div className="pf-find">
          <label htmlFor="pf-find">Find</label>
          <input id="pf-find" type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Player node, payment hash or Q3" autoComplete="off" spellCheck={false} />
          <button className="c-link" onClick={csv} disabled={!p.payouts.length}>
            Download all (CSV)
          </button>
        </div>
      </div>
      <p className="pf-sub">
        Each prize pays an invoice the winner's own node created when they answered. The preimage comes from the player's device: the hub only learns it if the
        payment reached them. "✓" means the preimage hashes to the payment hash, checked in your browser. Speed is the time from the reveal to the hub confirming
        the payment.
      </p>
      {one && (
        <div className="pf-receipt" aria-live="polite">
          <NodeCoin pubkey={one[0].pubkey} label={short(one[0].pubkey, 6)} />
          <div>
            <div className="pf-receipt-v">{ckb(sumAmount(one.filter((x) => x.status === "success")))} CKB</div>
            <div className="pf-receipt-n">
              {one.filter((x) => x.status === "success").length} of {one.length} payouts to this node succeeded
            </div>
          </div>
        </div>
      )}
      <div className="pf-scroll" role="region" aria-label="Payouts" tabIndex={0}>
        <table className="pf-table">
          <thead>
            <tr>
              <th scope="col">Player node</th>
              <th scope="col">Q</th>
              <th scope="col" className="num">
                CKB
              </th>
              <th scope="col" className="num">
                Speed
              </th>
              <th scope="col">Status</th>
              <th scope="col" className="num">
                Tries
              </th>
              <th scope="col">How</th>
              <th scope="col">Payment hash</th>
              <th scope="col">Preimage (receipt)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((po) => (
              <tr key={po.id}>
                <td>
                  <NodeCoin pubkey={po.pubkey} label={short(po.pubkey, 4)} />
                </td>
                <td>Q{po.q + 1}</td>
                <td className="num">{ckb(po.amount)}</td>
                <td className="num pf-mono-ink">{ms(po.latencyMs)}</td>
                <td className="wrap">
                  <span className={`pf-st ${payoutTone(po.status)}`}>{PAYOUT_LABEL[po.status] ?? po.status}</span>
                  {po.reason && <div className="pf-cell-note">{po.reason}</div>}
                </td>
                <td className="num">{po.attempts}</td>
                <td>{po.method ?? "–"}</td>
                <td className="pf-mono" title={po.paymentHash ?? ""}>
                  {short(po.paymentHash, 6)}
                </td>
                <td className="pf-mono" title={po.preimage ?? ""}>
                  {short(po.preimage, 6)} {po.preimage && <PreMark v={pre[po.id]} />}
                </td>
              </tr>
            ))}
            {!shown.length && (
              <tr>
                <td colSpan={9} className="pf-mute">
                  {p.payouts.length ? "No payout matches." : "No payouts yet."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="pf-sub">
        Showing {shown.length.toLocaleString()} of {p.payouts.length.toLocaleString()}.
      </div>
      <details className="pf-details">
        <summary>All {p.attempts.length.toLocaleString()} payment attempts</summary>
        <ul className="pf-events">
          {p.attempts.map((a) => (
            <li key={`${a.payout_id}-${a.n}`}>
              payout {a.payout_id} try {a.n} {a.method} {a.status} {short(a.payment_hash, 6)} {a.error ?? ""}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
