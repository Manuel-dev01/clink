// Sponsor-side Fiber operations on the in-browser node (slot "sponsor"): the channel to the hub,
// checking and paying the hold invoices, and reading back our own payments.
// Only types come from lib/fiberNode here, so this file never pulls fiber-js into the page.
import type { PlayerNode } from "../lib/fiberNode";

const hex = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
const bare = (pk: string) => pk.replace(/^0x/i, "").toLowerCase();
const num = (h: unknown) => (typeof h === "string" && h ? Number(BigInt(h)) : 0);

export interface SponsorChannel {
  channelId: string;
  state: string;
  flags: string;
  /** Our side, including amounts held in TLCs (fnn keeps them in local_balance until settled). */
  local: number;
  /** Held right now: our payments the hub has not settled or cancelled yet. */
  offered: number;
  outpoint: string | null;
  closeTx: string | null;
  createdAt: number;
  failure: string | null;
  closed: boolean;
  /** Closed uncooperatively (force close). */
  forced: boolean;
}

function view(c: any): SponsorChannel {
  const state = c.state?.state_name ?? "?";
  const flags = String(c.state?.state_flags ?? "");
  return {
    channelId: c.channel_id,
    state,
    flags,
    local: num(c.local_balance),
    offered: num(c.offered_tlc_balance),
    outpoint: c.channel_outpoint ?? null,
    closeTx: c.shutdown_transaction_hash ?? null,
    createdAt: num(c.created_at),
    failure: c.failure_detail ?? null,
    closed: state === "Closed",
    forced: /UNCOOPERATIVE/.test(flags),
  };
}

/**
 * Every channel with the hub, newest first. Plain list_channels hides opens still in progress and
 * failed ones (SPIKES.md S4 correction), so this also reads `only_pending`.
 */
export async function hubChannels(node: PlayerNode, hubPubkey: string): Promise<SponsorChannel[]> {
  const [all, pending] = await Promise.all([
    node.fiber.invokeCommand("list_channels", [{ pubkey: hubPubkey, include_closed: true }]),
    node.fiber.invokeCommand("list_channels", [{ only_pending: true }]).catch(() => ({ channels: [] })),
  ]);
  const m = new Map<string, SponsorChannel>();
  for (const c of [...((pending?.channels ?? []) as any[]), ...((all?.channels ?? []) as any[])]) {
    if (c.pubkey && bare(c.pubkey) !== bare(hubPubkey)) continue;
    m.set(c.channel_id, view(c));
  }
  return [...m.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/** The channel the page is about: a ready one, else one still opening or closing, else the latest. */
export function pickChannel(list: SponsorChannel[]): SponsorChannel | null {
  return list.find((c) => c.state === "ChannelReady") ?? list.find((c) => !c.closed) ?? list[0] ?? null;
}

/** What the ready channels can still send: local balance minus what is already held. */
export const spendable = (list: SponsorChannel[]) => list.filter((c) => c.state === "ChannelReady").reduce((a, c) => a + Math.max(0, c.local - c.offered), 0);

/** Open a private channel to the hub. The hub auto-accepts it (see funding.ts for the amount). */
export async function openToHub(node: PlayerNode, hubPubkey: string, funding: number) {
  return node.fiber.invokeCommand("open_channel", [{ pubkey: hubPubkey, funding_amount: hex(funding), public: false }]);
}

/** Give up an open the hub never answered (before any funding tx). */
export async function abandonOpen(node: PlayerNode, channelId: string) {
  await node.fiber.invokeCommand("abandon_channel", [{ channel_id: channelId }]);
}

export interface EscrowList {
  showId: string;
  commitment: string;
  tranches: { n: number; amount: number; paymentHash: string; invoice: string | null; status: string }[];
}

/**
 * The checks scripts/sponsor-pay.ts makes, on our own node's parse_invoice: testnet currency, the
 * exact amount and payment hash the server lists, a description naming this show and its
 * answer-key commitment H, and (in addition) that the hub is the payee. Empty = safe to pay.
 */
export async function checkTranche(node: PlayerNode, showId: string, commitment: string, hubPubkey: string, t: EscrowList["tranches"][number]): Promise<string[]> {
  if (!t.invoice) return ["no invoice yet"];
  const { invoice } = await node.fiber.invokeCommand("parse_invoice", [{ invoice: t.invoice }]);
  const attrs = (invoice?.data?.attrs ?? []) as Record<string, unknown>[];
  const attr = (k: string) => attrs.find((a) => k in a)?.[k];
  const desc = String(attr("description") ?? "");
  const payee = attr("payee_public_key");
  return [
    invoice?.currency !== "Fibt" && `currency ${invoice?.currency}`,
    BigInt(invoice?.amount ?? 0) !== BigInt(t.amount) && `amount ${invoice?.amount}`,
    invoice?.data?.payment_hash !== t.paymentHash && "payment hash",
    !desc.includes(`Clink! ${showId} `) && "description does not name the show",
    !desc.includes(`H=${commitment}`) && "description does not carry the commitment",
    (typeof payee !== "string" || bare(payee) !== bare(hubPubkey)) && "not payable to the show's hub",
  ].filter((x): x is string => typeof x === "string");
}

export async function payInvoice(node: PlayerNode, invoice: string): Promise<{ status: string; error: string | null }> {
  const p = await node.fiber.invokeCommand("send_payment", [{ invoice }]);
  return { status: String(p?.status ?? "?"), error: p?.failed_error ?? null };
}

export interface MyPayment {
  status: string; // Created | Inflight | Success | Failed
  error: string | null;
}

/** Our own node's record of a payment, or null if we never sent it. */
export async function myPayment(node: PlayerNode, paymentHash: string): Promise<MyPayment | null> {
  try {
    const p = await node.fiber.invokeCommand("get_payment", [{ payment_hash: paymentHash }]);
    return { status: String(p?.status ?? "?"), error: p?.failed_error ?? null };
  } catch {
    return null; // "Payment session not found": not sent from this wallet
  }
}
