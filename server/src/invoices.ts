// Checks an invoice a player sent us before we ever try to pay it.
import { db } from "./db.ts";
import { fromHex, hub, invoiceAttr } from "./hub.ts";

export interface CheckedInvoice {
  invoice: string;
  paymentHash: string;
}

/**
 * The invoice must: be testnet (Fibt), be for exactly `amount`, be signed by the player's own node
 * (payee_public_key), have at least `minLifeMs` left, and use a payment hash we have never seen.
 * The last rule stops one invoice from being submitted for two questions.
 */
export async function checkInvoice(invoice: string, pubkey: string, amount: number, minLifeMs = 5 * 60_000): Promise<CheckedInvoice> {
  if (typeof invoice !== "string" || invoice.length > 2000) throw new Error("bad invoice");
  const { invoice: inv } = await hub.parseInvoice(invoice);
  if (inv.currency !== "Fibt") throw new Error(`wrong currency ${inv.currency}`);
  if (fromHex(inv.amount) !== amount) throw new Error(`invoice amount ${fromHex(inv.amount)} != ${amount}`);
  const payee = invoiceAttr<string>(inv, "payee_public_key");
  if (!payee || payee.replace(/^0x/, "") !== pubkey.replace(/^0x/, "")) throw new Error("invoice is not payable to this player's node");
  const expirySecs = fromHex(invoiceAttr<string>(inv, "expiry_time") ?? "0x0");
  if (expirySecs) {
    const expiresAt = fromHex(inv.data.timestamp) + expirySecs * 1000;
    if (expiresAt - Date.now() < minLifeMs) throw new Error("invoice expires too soon");
  }
  const hash = inv.data.payment_hash;
  const used =
    db.prepare("SELECT 1 FROM answers WHERE invoice_hash = ?").get(hash) ??
    db.prepare("SELECT 1 FROM payout_attempts WHERE payment_hash = ?").get(hash) ??
    db.prepare("SELECT 1 FROM payouts WHERE payment_hash = ?").get(hash);
  if (used) throw new Error("invoice payment hash already used");
  return { invoice, paymentHash: hash };
}
