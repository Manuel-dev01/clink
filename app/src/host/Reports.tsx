// Host reports: downloads made in the browser from data the host already has access to.
//   - payouts CSV and players CSV: GET /api/host/shows/:id/report (host token; names, per-player totals)
//   - show report (printable HTML): the public proof (/api/shows/:id/proof) + the report rows
// Stats are the server's own (showStats, the same numbers as the host console and the proof page);
// nothing here is estimated. CSV cells are quoted and guarded against spreadsheet formulas.
import "./reports.css";
import { useState } from "react";
import { getJson } from "../lib/api";
import { computeCommitment } from "../lib/commit";
import { short } from "../lib/format";
import { download, perQuestion, type Proof } from "../proof/paper";

interface ReportPayout {
  id: number;
  q: number;
  pubkey: string;
  name: string | null;
  amount: number;
  status: string;
  attempts: number;
  method: string | null;
  latencyMs: number | null;
  reason: string | null;
  paymentHash: string | null;
  createdAt: number;
  updatedAt: number;
}
interface ReportPlayer {
  pubkey: string;
  name: string;
  device: string;
  joinedAt: number;
  stage: string;
  readyAt: number | null;
  timeToReadyMs: number | null;
  answers: number;
  correct: number;
  won: number;
  cashedOutAt: number | null;
}
interface HostReport {
  showId: string;
  generatedAt: number;
  payouts: ReportPayout[];
  players: ReportPlayer[];
}

// ---------------------------------------------------------------- CSV

/**
 * One CSV cell (RFC 4180): quoted when it holds a quote, comma, CR/LF or edge whitespace. Text that a
 * spreadsheet would run as a formula (starting with = + - @, tab or CR, also after leading spaces, or
 * their full-width forms) gets a leading apostrophe. Numbers are written as they are.
 */
export function csvCell(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  let s = String(v);
  if (/^\s*[=+\-@\t\r＝＋－＠]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s) || /^\s|\s$/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}
export function toCsv(header: string[], rows: unknown[][]): string {
  // BOM so spreadsheet apps read names as UTF-8; CRLF per RFC 4180.
  return "﻿" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
/** Shannons as an exact decimal CKB string (no float rounding). */
export function ckbExact(shannons: number): string {
  const v = BigInt(Math.round(shannons));
  const neg = v < 0n;
  const a = neg ? -v : v;
  const frac = (a % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${a / 100_000_000n}${frac ? `.${frac}` : ""}`;
}
const utc = (t: number | null | undefined) => (t ? new Date(t).toISOString() : "");
const who = (name: string | null | undefined, pubkey: string) => (name && name.trim() ? name : short(pubkey, 6));

function payoutsCsv(r: HostReport) {
  return toCsv(
    ["question", "player", "pubkey_short", "amount_ckb", "status", "latency_ms", "attempts", "method", "reason", "payment_hash", "created_utc", "updated_utc"],
    r.payouts.map((p) => [
      p.q + 1,
      who(p.name, p.pubkey),
      short(p.pubkey, 6),
      ckbExact(p.amount),
      p.status,
      p.latencyMs,
      p.attempts,
      p.method,
      p.reason,
      p.paymentHash,
      utc(p.createdAt),
      utc(p.updatedAt),
    ]),
  );
}

function playersCsv(r: HostReport) {
  return toCsv(
    ["name", "device", "pubkey_short", "joined_utc", "onboarding_stage_now", "time_to_ready_ms", "answers", "correct", "ckb_won", "cashed_out", "cashed_out_utc"],
    r.players.map((p) => [
      p.name,
      p.device,
      short(p.pubkey, 6),
      utc(p.joinedAt),
      p.stage,
      p.timeToReadyMs,
      p.answers,
      p.correct,
      ckbExact(p.won),
      p.cashedOutAt ? "yes" : "no",
      utc(p.cashedOutAt),
    ]),
  );
}

// ---------------------------------------------------------------- show report (printable HTML)

const esc = (v: unknown) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const msTxt = (v: number | null | undefined) => (v == null ? "–" : v < 1000 ? `${v} ms` : `${(v / 1000).toFixed(2)} s`);
const pctTxt = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 1000) / 10}%`);
const PENDING = ["waiting", "queued", "awaiting_invoice", "inflight"];

async function showReportHtml(p: Proof, r: HostReport) {
  const s = p.show;
  const st = p.stats;
  let commit: string;
  if (s.salt && s.questions) {
    const computed = await computeCommitment(s.questions, s.salt);
    commit = computed === s.commitment ? "Matches: the revealed answer key and salt hash to the published commitment." : `DOES NOT MATCH: recomputed ${computed}.`;
  } else commit = "Not checkable yet: the answer key and salt are revealed when the show ends.";

  const by = (k: string) => st?.payouts?.byStatus?.[k] ?? 0;
  const pendingN = PENDING.reduce((a, k) => a + by(k), 0);
  const paidCkb = r.payouts.filter((x) => x.status === "success").reduce((a, x) => a + x.amount, 0);
  const sum = (f: (t: Proof["escrow"][number]) => boolean) => p.escrow.filter(f).reduce((a, t) => a + t.amount, 0);
  const esc_ = p.escrow.length
    ? [
        ["Tranches", `${p.escrow.length} · ${ckbExact(sum(() => true))} CKB in hold invoices`],
        ["Locked by the sponsor", `${ckbExact(sum((t) => t.heldAt != null))} CKB (${p.escrow.filter((t) => t.heldAt != null).length} paid and held)`],
        ["Held now", `${ckbExact(sum((t) => t.status === "held"))} CKB`],
        ["Settled to the hub", `${ckbExact(sum((t) => t.status === "settled"))} CKB`],
        ["Refunded to the sponsor", `${ckbExact(sum((t) => t.status === "cancelled" && t.heldAt != null))} CKB`],
        ["Never paid by the sponsor", `${ckbExact(sum((t) => t.heldAt == null))} CKB`],
      ]
    : [["Escrow", "None: no hold invoices for this show."]];
  const proofUrl = `${location.origin}/proof/${s.id}`;
  const kv = (rows: (string | number)[][]) => `<table class="kv">${rows.map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;
  const qs = perQuestion(p);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(s.title)} · Clink! show report</title>
<style>
:root{color-scheme:light}body{margin:0;background:#f7f5f0;color:#1a1714;font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 16px 48px}h1{font:400 44px/1 Georgia,serif;margin:4px 0 8px}h2{font-size:18px;margin:28px 0 8px;border-top:1px solid #1a1714;padding-top:12px}
.mute{color:#5e5547}.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px;word-break:break-all}a{color:#8a5a00}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #d6cdbc;vertical-align:top}
.kv th{width:40%;font-weight:600;color:#5e5547}.num{text-align:right;font-variant-numeric:tabular-nums}thead th{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:#5e5547}
.ok{color:#1b6e48;font-weight:700}.bad{color:#b3262b;font-weight:700}@media print{body{background:#fff}main{padding:0}a{color:#000}}
</style></head><body><main>
<div class="mute">Clink! show report · CKB testnet · generated ${esc(new Date().toISOString().replace("T", " ").slice(0, 19))} UTC</div>
<h1>${esc(s.title)}</h1>
<div class="mute">Show ${esc(s.id)} · ${esc(s.status)}</div>
<h2>Times (UTC)</h2>
${kv([
  ["Created", utc(s.createdAt) || "–"],
  ["Started", utc(s.startedAt) || "–"],
  ["Ended", utc(s.endedAt) || "–"],
])}
<h2>Answer key commitment</h2>
<p class="mono">${esc(s.commitment)}</p>
<p class="${s.salt ? (commit.startsWith("Matches") ? "ok" : "bad") : "mute"}">${esc(commit)}</p>
<h2>Players and answers</h2>
${kv([
  ["Players joined", st?.joins ?? r.players.length],
  ["Devices (bot = our test players)", Object.entries(st?.devices ?? {}).map(([k, v]) => `${k} ${v}`).join(", ") || "–"],
  ["Reached Ready", `${st?.reachedReady ?? "–"} (${pctTxt(st?.readyShare)})`],
  ["Time to Ready p50 / p95", `${msTxt(st?.timeToReadyMs?.p50)} / ${msTxt(st?.timeToReadyMs?.p95)} (n = ${st?.timeToReadyMs?.n ?? 0}, new players only)`],
  ["Answers", `${st?.answers ?? "–"} (${st?.correct ?? "–"} correct)`],
  ["Cashed out after the show started", st?.cashedOut ?? "–"],
])}
<h2>Payouts</h2>
${kv([
  ["Payouts", st?.payouts?.total ?? r.payouts.length],
  ["Succeeded", `${by("success")} (${pctTxt(st?.payouts?.successRate)}) · ${ckbExact(paidCkb)} CKB paid`],
  ["Failed (abandoned after retries)", by("abandoned")],
  ["Outcome unknown", by("unknown")],
  ["Still pending", pendingN],
  ["Retried / paid by keysend", `${st?.payouts?.retried ?? 0} / ${st?.payouts?.keysend ?? 0}`],
  ["Latency, reveal to paid: median (p50) / p95", `${msTxt(st?.payouts?.latencyMs?.p50)} / ${msTxt(st?.payouts?.latencyMs?.p95)} (n = ${st?.payouts?.latencyMs?.n ?? 0}, successful payouts)`],
])}
<h2>By question</h2>
<table><thead><tr><th>Q</th><th class="num">Answered</th><th class="num">Right</th><th class="num">Paid</th><th class="num">CKB paid</th><th class="num">p50</th><th>Tranche</th></tr></thead><tbody>
${qs
  .map(
    (q) =>
      `<tr><td>${q.q + 1}</td><td class="num">${q.answered ?? "–"}</td><td class="num">${q.winners ?? "–"}</td><td class="num">${q.paidCount}/${q.payouts}</td><td class="num">${ckbExact(q.paid)}</td><td class="num">${esc(msTxt(q.p50))}</td><td>${q.tranche ? `${ckbExact(q.tranche.amount)} CKB, ${esc(q.tranche.status)}` : "–"}</td></tr>`,
  )
  .join("\n")}
</tbody></table>
<h2>Sponsor escrow</h2>
${kv(esc_)}
<h2>Proof</h2>
<p>Every payout, preimage, channel and escrow decision: <a href="${esc(proofUrl)}">${esc(proofUrl)}</a></p>
<p class="mute">Numbers are the show server's own (the same computation as the host console's metrics and the proof page). Latencies are nearest-rank percentiles. Testnet CKB has no money value.</p>
</main></body></html>
`;
}

// ---------------------------------------------------------------- UI

type Kind = "payouts" | "players" | "report";

export function Reports({ showId, token }: { showId: string; token: string }) {
  const [busy, setBusy] = useState<Kind | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function make(kind: Kind) {
    setBusy(kind);
    setMsg(null);
    try {
      const r = await getJson<HostReport>(`/api/host/shows/${showId}/report`, token);
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      if (kind === "payouts") {
        download(`clink-${showId}-payouts-${stamp}.csv`, payoutsCsv(r), "text/csv;charset=utf-8");
        setMsg({ ok: true, text: `Payouts CSV saved: ${r.payouts.length} rows.` });
      } else if (kind === "players") {
        download(`clink-${showId}-players-${stamp}.csv`, playersCsv(r), "text/csv;charset=utf-8");
        setMsg({ ok: true, text: `Players CSV saved: ${r.players.length} rows.` });
      } else {
        const p = await getJson<Proof>(`/api/shows/${showId}/proof`);
        download(`clink-${showId}-report-${stamp}.html`, await showReportHtml(p, r), "text/html;charset=utf-8");
        setMsg({ ok: true, text: "Show report saved (HTML: open it and print, or save as PDF)." });
      }
    } catch (e) {
      setMsg({ ok: false, text: `Couldn't build it: ${(e as Error).message}` });
    }
    setBusy(null);
  }

  const btn = (k: Kind, label: string) => (
    <button className="c-btn ghost sm" disabled={busy != null} onClick={() => make(k)}>
      {busy === k ? "Preparing…" : label}
    </button>
  );
  return (
    <section className="rp" aria-labelledby="rp-h">
      <h3 id="rp-h" className="rp-h">
        Reports
      </h3>
      <p className="rp-p">Made in this browser from the server's records, as of now. Times in UTC.</p>
      <div className="rp-actions">
        {btn("payouts", "Payouts CSV")}
        {btn("players", "Players CSV")}
        {btn("report", "Show report")}
      </div>
      <p className={`rp-msg${msg && !msg.ok ? " bad" : ""}`} role="status" aria-live="polite">
        {msg?.text ?? ""}
      </p>
    </section>
  );
}
