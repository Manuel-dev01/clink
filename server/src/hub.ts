// Minimal typed client for the hub's fnn v0.10.1 JSON-RPC (localhost only).
// Field names checked against crates/fiber-lib/src/rpc/README.md at tag v0.10.1
// (copy in research/fiber-v0.10.1/rpc_README.md).
import { config } from "./config.ts";

export type Hex = `0x${string}`;
export const toHex = (n: number | bigint) => `0x${BigInt(n).toString(16)}` as Hex;
export const fromHex = (h: string | null | undefined) => (h ? Number(BigInt(h)) : 0);

export interface Script {
  code_hash: Hex;
  hash_type: "type" | "data" | "data1" | "data2";
  args: Hex;
}
export interface ChannelState {
  state_name: string;
  state_flags?: string;
}
export interface Channel {
  channel_id: Hex;
  is_public: boolean;
  is_acceptor: boolean;
  is_one_way: boolean;
  channel_outpoint: Hex | null;
  pubkey: string;
  state: ChannelState;
  local_balance: Hex;
  remote_balance: Hex;
  offered_tlc_balance: Hex;
  received_tlc_balance: Hex;
  created_at: Hex;
  enabled: boolean;
  shutdown_transaction_hash: Hex | null;
  failure_detail: string | null;
}
export type PaymentStatus = "Created" | "Inflight" | "Success" | "Failed";
export interface Payment {
  payment_hash: Hex;
  payment_preimage: Hex | null;
  status: PaymentStatus;
  created_at: Hex;
  last_updated_at: Hex;
  failed_error: string | null;
  fee: Hex;
}
export type InvoiceStatus = "Open" | "Cancelled" | "Expired" | "Received" | "Paid";
export interface ParsedInvoice {
  currency: "Fibb" | "Fibt" | "Fibd";
  amount: Hex | null;
  signature: string | null;
  data: { timestamp: Hex; payment_hash: Hex; attrs: Record<string, unknown>[] };
}

export class RpcError extends Error {
  constructor(public method: string, public code: number | undefined, message: string) {
    super(`${method}: ${message}`);
  }
}
/** The request may or may not have reached the node (network error, timeout). */
export class RpcTransportError extends Error {}

let nextId = 1;
export async function rpc<T>(method: string, params?: unknown, url = config.hubRpc, timeoutMs = 30_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params: params === undefined ? [] : [params] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new RpcTransportError(`${method}: ${(e as Error).message}`);
  }
  const body = (await res.json()) as { result?: T; error?: { code: number; message: string } };
  if (body.error) throw new RpcError(method, body.error.code, body.error.message);
  return body.result as T;
}

export const hub = {
  nodeInfo: () =>
    rpc<{
      pubkey: string;
      version: string;
      default_funding_lock_script: Script;
      /** Inbound channels are auto-accepted when the opener's funding minus its reserve is at least this. */
      open_channel_auto_accept_min_ckb_funding_amount?: Hex;
      /** What this node puts into an auto-accepted channel (its own reserve). */
      auto_accept_channel_ckb_funding_amount?: Hex;
    }>("node_info"),
  listPeers: (timeoutMs?: number) => rpc<{ peers: { pubkey: string; address: string }[] }>("list_peers", undefined, config.hubRpc, timeoutMs),
  disconnectPeer: (pubkey: string) => rpc<null>("disconnect_peer", { pubkey }),
  listChannels: (p: { pubkey?: string; include_closed?: boolean; only_pending?: boolean } = {}, timeoutMs?: number) =>
    rpc<{ channels: Channel[] }>("list_channels", p, config.hubRpc, timeoutMs),
  abandonChannel: (channel_id: string) => rpc<null>("abandon_channel", { channel_id }),
  openChannel: (p: { pubkey: string; funding_amount: Hex; public: boolean; one_way: boolean }) =>
    rpc<{ temporary_channel_id: Hex }>("open_channel", p),
  sendPayment: (p: Record<string, unknown>) => rpc<Payment>("send_payment", p),
  getPayment: (payment_hash: string) => rpc<Payment>("get_payment", { payment_hash }),
  parseInvoice: (invoice: string) => rpc<{ invoice: ParsedInvoice }>("parse_invoice", { invoice }),
  newInvoice: (p: Record<string, unknown>) => rpc<{ invoice_address: string; invoice: ParsedInvoice }>("new_invoice", p),
  getInvoice: (payment_hash: string) =>
    rpc<{ invoice_address: string; invoice: ParsedInvoice; status: InvoiceStatus }>("get_invoice", { payment_hash }),
  settleInvoice: (payment_hash: string, payment_preimage: string) => rpc<null>("settle_invoice", { payment_hash, payment_preimage }),
  cancelInvoice: (payment_hash: string) =>
    rpc<{ invoice_address: string; invoice: ParsedInvoice; status: InvoiceStatus }>("cancel_invoice", { payment_hash }),
};

/**
 * The sponsor's node (demo path only: we run the sponsor). A third-party sponsor pays the tranche
 * invoices from their own node instead, and the server never talks to it.
 */
export const sponsorNode = {
  nodeInfo: () => rpc<{ pubkey: string }>("node_info", undefined, config.sponsorRpc),
  sendPayment: (invoice: string) => rpc<Payment>("send_payment", { invoice }, config.sponsorRpc),
  getPayment: (payment_hash: string) => rpc<Payment>("get_payment", { payment_hash }, config.sponsorRpc),
  listChannels: () => rpc<{ channels: Channel[] }>("list_channels", {}, config.sponsorRpc),
};

export function invoiceAttr<T = unknown>(inv: ParsedInvoice, key: string): T | undefined {
  for (const a of inv.data.attrs) if (key in a) return a[key] as T;
  return undefined;
}
