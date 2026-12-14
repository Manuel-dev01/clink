// Shared by the proof page and the sponsor view: the proof API's shape, small derivations from it,
// and the light "paper" page pieces (nav, checks, pool bar). Styles: proof.css (.pf-*).
import type { ReactNode } from "react";
import { ccc } from "@ckb-ccc/core";
import { CheckIcon, CrossIcon, Wordmark, coinColour } from "../lib/brand";

export interface Proof {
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
  payouts: Payout[];
  attempts: { payout_id: number; n: number; method: string; payment_hash: string | null; status: string; error: string | null }[];
  channels: { pubkey: string; channel_id: string | null; channel_outpoint: string | null; grant_tx: string | null; close_tx: string | null; stage: string }[];
  escrow: Tranche[];
  events: { id: number; ts: number; type: string; data: any }[];
}
export interface Payout {
  id: number;
  q: number;
  pubkey: string;
  amount: number;
  status: string;
  attempts: number;
  method: string | null;
  paymentHash: string | null;
  preimage: string | null;
  latencyMs: number | null;
  reason: string | null;
}
export interface Tranche {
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

export const TRANCHE_LABEL: Record<Tranche["status"], string> = {
  creating: "creating",
  open: "open (not paid)",
  held: "paid, held",
  settled: "settled",
  cancelled: "cancelled",
  expired: "expired",
};
export const TRANCHE_FINAL: Tranche["status"][] = ["settled", "cancelled", "expired"];
export const PAYOUT_PENDING = ["waiting", "queued", "awaiting_invoice", "inflight"];

/** Times on these pages are UTC, said so: it is an audit record read from anywhere. */
export const hhmmss = (t: number | null | undefined) => (t ? new Date(t).toISOString().slice(11, 19) + " UTC" : "–");
export const hhmm = (t: number | null | undefined) => (t ? new Date(t).toISOString().slice(11, 16) : "–");
const dayFmt = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** "Sun 13 Dec 2026, 18:02–18:09 UTC" (end left out while the show is on). */
export function showWhen(s: Proof["show"]) {
  const start = s.startedAt ?? s.createdAt;
  return `${dayFmt.format(new Date(start))}, ${hhmm(start)}${s.endedAt ? `–${hhmm(s.endedAt)}` : ""} UTC`;
}

export const sumAmount = <T extends { amount: number }>(xs: T[]) => xs.reduce((a, x) => a + x.amount, 0);
export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

const enc = (h: string) => ccc.bytesFrom(h);
/** Which hash the preimage matches: fnn's default is CKB blake2b-256; sha256 is the other option. null = neither. */
export async function preimageMatches(preimage: string, hash: string) {
  if (ccc.hashCkb(enc(preimage)) === hash) return "blake2b";
  const d = await crypto.subtle.digest("SHA-256", new Uint8Array(enc(preimage)));
  return ccc.hexFrom(new Uint8Array(d)) === hash ? "sha256" : null;
}

export function escrowTotals(tranches: Tranche[]) {
  const by = (st: Tranche["status"][]) => sumAmount(tranches.filter((t) => st.includes(t.status)));
  return {
    n: tranches.length,
    total: sumAmount(tranches),
    held: by(["held"]),
    settled: by(["settled"]),
    refunded: by(["cancelled"]),
    expired: by(["expired"]),
    open: by(["open", "creating"]),
    heldCount: tranches.filter((t) => t.status === "held").length,
    final: tranches.length > 0 && tranches.every((t) => TRANCHE_FINAL.includes(t.status)),
    closedAt: Math.max(0, ...tranches.map((t) => t.settledAt ?? t.cancelledAt ?? 0)) || null,
  };
}

export interface QRow {
  q: number;
  text: string | null;
  answer: string | null;
  winners: number | null;
  answered: number | null;
  paid: number;
  paidCount: number;
  payouts: number;
  p50: number | null;
  tranche: Tranche | null;
}
/** One row per question, from the revealed key, the reveal events, the payouts and the tranches. */
export function perQuestion(p: Proof): QRow[] {
  const reveals = new Map<number, { counts?: number[]; winners?: number }>();
  let declared = 0;
  for (const e of p.events) {
    if (e.type === "reveal" && typeof e.data?.q === "number") reveals.set(e.data.q, e.data);
    if (e.type === "commitment_published" && typeof e.data?.questions === "number") declared = e.data.questions;
  }
  const n = Math.max(
    p.show.questions?.length ?? 0,
    declared,
    p.escrow?.length ?? 0,
    ...[...reveals.keys()].map((q) => q + 1),
    ...p.payouts.map((x) => x.q + 1),
  );
  const rows: QRow[] = [];
  for (let q = 0; q < n; q++) {
    const key = p.show.questions?.[q];
    const r = reveals.get(q);
    const po = p.payouts.filter((x) => x.q === q);
    const ok = po.filter((x) => x.status === "success");
    rows.push({
      q,
      text: key?.text ?? null,
      answer: key ? key.choices[key.answer] ?? null : null,
      winners: typeof r?.winners === "number" ? r.winners : null,
      answered: Array.isArray(r?.counts) ? r!.counts!.reduce((a, c) => a + c, 0) : null,
      paid: sumAmount(ok),
      paidCount: ok.length,
      payouts: po.length,
      p50: median(ok.filter((x) => x.latencyMs != null).map((x) => x.latencyMs!)),
      tranche: p.escrow?.find((t) => t.n === q) ?? null,
    });
  }
  return rows;
}

/** Save a string as a file, made in the browser from data already on the page. */
export function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- page pieces

export function PaperNav({ where, children }: { where: string; children?: ReactNode }) {
  return (
    <nav className="pf-nav pf-pad" aria-label="Page">
      <Wordmark size={24} href="/" />
      <span className="pf-where">{where}</span>
      <span className="pf-nav-end">
        {children}
        <span className="pf-tag">TESTNET</span>
      </span>
    </nav>
  );
}

export type CheckState = "ok" | "bad" | "wait";
export function Check({ state, big = false, children }: { state: CheckState; big?: boolean; children: ReactNode }) {
  return (
    <div className={`pf-check ${state}${big ? " big" : ""}`}>
      <span className="pf-check-dot" aria-hidden>
        {state === "ok" ? <CheckIcon size={big ? 18 : 14} /> : state === "bad" ? <CrossIcon size={big ? 16 : 12} colour="#fff" /> : null}
      </span>
      <span>
        <span className="sr-only">{state === "ok" ? "Passed: " : state === "bad" ? "Failed: " : "Pending: "}</span>
        {children}
      </span>
    </div>
  );
}

/** Player node as a coin in their colour plus the short pubkey (the proof has no names). */
export function NodeCoin({ pubkey, label }: { pubkey: string; label: string }) {
  return (
    <span className="pf-node">
      <span className="pf-coin" style={{ background: coinColour(pubkey) }} aria-hidden />
      <span className="pf-mono-ink">{label}</span>
    </span>
  );
}

export interface Seg {
  kind: "settled" | "paid" | "kept" | "held" | "refunded" | "open";
  value: number;
  label: string;
}
/** Stacked bar of a whole (sum of segments, or `of`). Hatched = back to the sponsor. Decorative: the numbers are in the text. */
export function PoolBar({ segs, of, small = false }: { segs: Seg[]; of?: number; small?: boolean }) {
  const whole = of ?? segs.reduce((a, s) => a + s.value, 0);
  return (
    <span className={`pf-bar${small ? " sm" : ""}`} aria-hidden>
      {whole > 0 &&
        segs
          .filter((s) => s.value > 0)
          .map((s) => <span key={s.kind} className={`seg ${s.kind}`} style={{ width: `${Math.min(100, (s.value / whole) * 100)}%` }} />)}
    </span>
  );
}
export function Legend({ items }: { items: { kind: Seg["kind"]; text: string }[] }) {
  return (
    <div className="pf-legend">
      {items.map((i) => (
        <span key={i.kind}>
          <span className={`sw seg ${i.kind}`} aria-hidden />
          {i.text}
        </span>
      ))}
    </div>
  );
}
