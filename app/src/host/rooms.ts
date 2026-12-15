import type { DraftQ } from "./QuestionEditor";

// Host keys for the rooms opened in this browser. The key runs one room; the server keeps only its
// hash, so this copy and the private host link are the only ways back in.
export interface Room {
  id: string;
  title: string;
  key: string;
  at: number;
}
const STORE = "clink-rooms";

export function myRooms(): Room[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    return Array.isArray(v) ? v.filter((r) => r && typeof r.id === "string" && typeof r.key === "string") : [];
  } catch {
    return [];
  }
}

export function saveRoom(r: Room) {
  try {
    localStorage.setItem(STORE, JSON.stringify([r, ...myRooms().filter((x) => x.id !== r.id)].slice(0, 50)));
  } catch {
    /* private window: the room still works until this page closes */
  }
}

/** The private link. The key sits after #, which browsers never send to a server. */
export const hostLink = (id: string, key: string) => `${location.origin}/host?show=${id}#key=${key}`;

/** Takes a key out of the address bar and keeps it, so it isn't left on screen or in a screenshot. */
export function takeKeyFromUrl(): Room | null {
  const id = new URLSearchParams(location.search).get("show");
  const key = new URLSearchParams(location.hash.slice(1)).get("key");
  if (!key) return null;
  history.replaceState(null, "", location.pathname + location.search);
  if (!id) return null;
  const room = { id, title: myRooms().find((r) => r.id === id)?.title ?? "Your show", key, at: Date.now() };
  saveRoom(room);
  return room;
}

/** The show being written. Kept so a reload, or a phone dropping the tab, doesn't lose the questions. */
export interface Draft {
  title: string;
  prize: number;
  secs: number;
  maxPlayers: number;
  startAt: string;
  qs: DraftQ[];
}
const DRAFT = "clink-draft";

export function loadDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? "null") as Draft | null;
    const good =
      d &&
      [d.title, d.startAt].every((x) => typeof x === "string") &&
      [d.prize, d.secs, d.maxPlayers].every((x) => typeof x === "number") &&
      Array.isArray(d.qs) &&
      d.qs.length > 0 &&
      d.qs.every((q) => typeof q?.text === "string" && Array.isArray(q.choices) && q.choices.length === 4 && q.choices.every((c) => typeof c === "string") && typeof q.answer === "number");
    return good ? d : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: Draft) {
  try {
    localStorage.setItem(DRAFT, JSON.stringify(d));
  } catch {
    /* private window: nothing to keep it in */
  }
}

export function clearDraft() {
  try {
    localStorage.removeItem(DRAFT);
  } catch {
    /* nothing was kept */
  }
}
