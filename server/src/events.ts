// Append-only event log + in-process bus.
// Every state change that matters for the proof page or the metrics is written here first.
import { EventEmitter } from "node:events";
import { db, now } from "./db.ts";

export const bus = new EventEmitter();
bus.setMaxListeners(0);

const insert = db.prepare("INSERT INTO events (show_id, ts, type, data) VALUES (?, ?, ?, ?)");

export function logEvent(showId: string | null, type: string, data: Record<string, unknown> = {}) {
  const ts = now();
  const { lastInsertRowid } = insert.run(showId, ts, type, JSON.stringify(data));
  const ev = { id: Number(lastInsertRowid), showId, ts, type, data };
  bus.emit("event", ev);
  return ev;
}

export function eventsFor(showId: string, afterId = 0) {
  return (db.prepare("SELECT id, ts, type, data FROM events WHERE show_id = ? AND id > ? ORDER BY id").all(showId, afterId) as {
    id: number;
    ts: number;
    type: string;
    data: string;
  }[]).map((e) => ({ ...e, data: JSON.parse(e.data) }));
}
