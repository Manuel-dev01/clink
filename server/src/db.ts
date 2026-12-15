// SQLite storage (node:sqlite, built into Node 22.5+; no native build step).
// Amounts are stored in shannons (1 CKB = 1e8 shannons) as INTEGER.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.ts";

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");

db.exec(`
CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL,            -- lobby | running | ended | settled
  phase TEXT NOT NULL,             -- lobby | question | locked | reveal | final | ended
  current_q INTEGER NOT NULL DEFAULT -1,
  q_started_at INTEGER,
  q_deadline INTEGER,
  questions_json TEXT NOT NULL,    -- full set incl. answers; only revealed after the show
  salt TEXT NOT NULL,              -- hex; secret until the show ends
  commitment TEXT NOT NULL,        -- sha256(canonical(questions) || salt), published from creation
  prize_shannons INTEGER NOT NULL, -- per correct answer
  question_secs INTEGER NOT NULL,
  max_players INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  ended_at INTEGER,
  revealed_at INTEGER
);

-- One row per player node (pubkey), shared across shows: returning players keep their channel.
CREATE TABLE IF NOT EXISTS players (
  pubkey TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  name TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  user_agent TEXT,
  -- onboarding: new -> grant_queued -> granted -> open_queued -> opening -> ready | failed
  stage TEXT NOT NULL DEFAULT 'new',
  stage_detail TEXT,
  grant_tx TEXT,
  grant_sent_at INTEGER,
  granted_at INTEGER,
  open_attempts INTEGER NOT NULL DEFAULT 0,
  open_started_at INTEGER,
  channel_id TEXT,
  channel_outpoint TEXT,
  ready_at INTEGER,
  cashed_out_at INTEGER,
  close_tx TEXT
);

CREATE TABLE IF NOT EXISTS show_players (
  show_id TEXT NOT NULL REFERENCES shows(id),
  pubkey TEXT NOT NULL REFERENCES players(pubkey),
  joined_at INTEGER NOT NULL,
  device TEXT,
  PRIMARY KEY (show_id, pubkey)
);

CREATE TABLE IF NOT EXISTS answers (
  show_id TEXT NOT NULL,
  q INTEGER NOT NULL,
  pubkey TEXT NOT NULL,
  choice INTEGER NOT NULL,
  received_at INTEGER NOT NULL,    -- server clock
  invoice TEXT,
  invoice_hash TEXT,               -- payment hash of that invoice; unique across answers
  invoice_error TEXT,
  correct INTEGER,
  PRIMARY KEY (show_id, q, pubkey) -- one answer per player per question
);

-- Exactly one payout per (show, question, player). This UNIQUE key is the double-payout guard.
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  show_id TEXT NOT NULL,
  q INTEGER NOT NULL,
  pubkey TEXT NOT NULL,
  amount INTEGER NOT NULL,
  -- waiting (channel not ready) | queued | awaiting_invoice | inflight | success | abandoned | unknown
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_method TEXT NOT NULL,       -- invoice | fresh_invoice | keysend: how the next attempt pays
  invoice TEXT,                    -- the invoice to use for the next attempt
  awaiting_since INTEGER,          -- when we asked the player for a fresh invoice
  payment_hash TEXT,               -- of the current / last attempt
  preimage TEXT,
  method TEXT,                     -- invoice | keysend (of the successful attempt)
  created_at INTEGER NOT NULL,     -- = reveal time, the start for latency
  done_at INTEGER,
  latency_ms INTEGER,
  reason TEXT,
  UNIQUE (show_id, q, pubkey)
);

CREATE TABLE IF NOT EXISTS payout_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payout_id INTEGER NOT NULL REFERENCES payouts(id),
  n INTEGER NOT NULL,
  method TEXT NOT NULL,
  payment_hash TEXT,
  status TEXT NOT NULL,            -- Created | Inflight | Success | Failed | Unknown
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  error TEXT,
  UNIQUE (payout_id, n)
);

CREATE TABLE IF NOT EXISTS grants (
  tx_hash TEXT PRIMARY KEY,
  outputs INTEGER NOT NULL,
  amount_each INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  committed_at INTEGER,
  error TEXT
);

-- Append-only log: the proof page and the metrics are built from it.
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  show_id TEXT,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL
);
-- Sponsor escrow: one hold invoice per question ("tranche"), created by the hub. The preimage is
-- generated here and stays secret until the tranche is settled (docs/PAYMENTS.md, "Sponsor escrow").
CREATE TABLE IF NOT EXISTS escrow_tranches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  show_id TEXT NOT NULL REFERENCES shows(id),
  n INTEGER NOT NULL,              -- question index this tranche backs
  amount INTEGER NOT NULL,         -- shannons
  payment_hash TEXT NOT NULL UNIQUE, -- ckb_hash (blake2b-256) of the preimage
  preimage TEXT NOT NULL,          -- SECRET until settled
  invoice TEXT,                    -- encoded invoice; NULL until the hub has created it
  description TEXT NOT NULL,
  -- creating | open | held | settled | cancelled | expired
  status TEXT NOT NULL,
  decision TEXT,                   -- settle | cancel, fixed when the show ends
  reason TEXT,                     -- why that decision
  error TEXT,                      -- last error talking to the hub
  sponsor_sent_at INTEGER,         -- demo path: when the server asked the sponsor node to pay
  sponsor_status TEXT,             -- demo path: sponsor's get_payment status
  created_at INTEGER NOT NULL,
  held_at INTEGER,
  decided_at INTEGER,
  settled_at INTEGER,
  cancelled_at INTEGER,
  UNIQUE (show_id, n)
);

CREATE UNIQUE INDEX IF NOT EXISTS answers_invoice_hash ON answers(invoice_hash) WHERE invoice_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS events_show ON events(show_id, id);
CREATE INDEX IF NOT EXISTS payouts_status ON payouts(status);
CREATE INDEX IF NOT EXISTS players_stage ON players(stage);
`);

// Additive migrations: columns added after a table first shipped. ALTER TABLE ADD COLUMN only, so an
// existing database keeps every row and an older server build still reads it.
function addColumn(table: string, column: string, decl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
}
// Scheduled start shown to the room as a countdown (UTC ms). Informational: the host still starts.
addColumn("shows", "starts_at", "INTEGER");
// Self-serve rooms (rooms.ts): sha256 of the room's host key. NULL = created by the operator.
addColumn("shows", "host_key_hash", "TEXT");

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

export const now = () => Date.now();
