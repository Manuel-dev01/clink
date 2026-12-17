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

/** The reply as JSON. While the server restarts, nginx answers with its own HTML error page: say so plainly. */
async function readJson(r: Response): Promise<any> {
  const text = await r.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(r.ok ? "Unexpected reply from the server. Try again in a moment." : `The server isn't answering (${r.status}). Try again in a moment.`);
  }
}

export async function getJson<T>(path: string, token?: string): Promise<T> {
  const r = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const body = await readJson(r);
  if (!r.ok) throw new Error(body.error ?? r.statusText);
  return body as T;
}

export async function postJson<T>(path: string, body: unknown, token?: string): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const res = await readJson(r);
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
  /** Scheduled start (UTC ms) for the countdown, or null. The host still starts the show by hand. */
  startsAt: number | null;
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
/** A player as the room sees them: display name and a short coin key (colour only, not the pubkey). */
export interface Person {
  name: string;
  k: string;
}
/** The most recent joiners (newest first, capped) and how many are in. */
export interface Roster {
  total: number;
  people: Person[];
}
export interface StateMsg {
  t: "state";
  serverTime: number;
  show: ShowState;
  question: { q: number; text: string; choices: string[] } | null;
  /** winners: the first few who got it right */
  reveal: { q: number; answer: number; counts: number[]; winners?: Person[] } | null;
  /** In the lobby and on a client's first state only; keep the last one seen. */
  roster?: Roster;
}
/** Keep the last roster when a state broadcast leaves it out. */
export const withRoster = (next: StateMsg, prev: StateMsg | null): StateMsg => (next.roster || !prev?.roster ? next : { ...next, roster: prev.roster });

/** Between rounds: the top of the room after question `afterQ` (score = CKB won, in shannons). */
export interface BoardRow {
  rank: number;
  name: string;
  k: string;
  won: number;
  correct: number;
  avgMs: number | null;
}
export interface BoardMsg {
  t: "leaderboard";
  showId: string;
  afterQ: number;
  top: BoardRow[];
  ranked: number;
  paid: { amount: number; count: number };
}
/** This player's own place after question `afterQ`; rank null = no right answer yet. */
export interface MyRankMsg {
  t: "my_rank";
  showId: string;
  afterQ: number;
  rank: number | null;
  prevRank: number | null;
  won: number;
  correct: number;
  streak: number;
  ranked: number;
}
