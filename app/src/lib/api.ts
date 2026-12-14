export interface AppConfig {
  hubAddr: string;
  hubPubkey: string;
  ckbRpcUrl: string;
  grant: number;
  channel: number;
  oneWay: boolean;
  explorer: string;
  /** The hub's node_info auto-accept settings, shannons (null: not reported). Used by the sponsor's browser wallet. */
  hubAcceptMin?: number | null;
  hubAcceptFunding?: number | null;
}

export async function getJson<T>(path: string, token?: string): Promise<T> {
  const r = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const body = await r.json();
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body as T;
}

export async function postJson<T>(path: string, body: unknown, token?: string): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const res = await r.json();
  if (!r.ok) throw new Error(res.error ?? r.statusText);
  return res as T;
}

export interface ShowState {
  id: string;
  title: string;
  status: "lobby" | "running" | "ended" | "settled";
  phase: "lobby" | "question" | "locked" | "reveal" | "ended";
  currentQ: number;
  total: number;
  deadline: number | null;
  prize: number;
  questionSecs: number;
  commitment: string;
  players: number;
  ready: number;
  answered: number;
  maxPlayers: number;
  hubOk: boolean;
  escrow: EscrowSummary;
}
/** Sponsor escrow: hold invoices the sponsor paid to the hub, one per question (shannons). */
export interface EscrowSummary {
  tranches: number;
  total: number;
  held: number;
  settled: number;
  refunded: number;
  heldCount: number;
  locked: boolean;
}
export interface StateMsg {
  t: "state";
  serverTime: number;
  show: ShowState;
  question: { q: number; text: string; choices: string[] } | null;
  reveal: { q: number; answer: number; counts: number[] } | null;
}
