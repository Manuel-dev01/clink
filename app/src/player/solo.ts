// "Try it alone": one visitor, one page. The landing page opens a 1-seat room through the public
// room API and keeps its host key in this browser (host/rooms.ts). The player page then runs that
// room by itself with the same host calls a host's laptop would make: start, reveal, next.
// Payouts, onboarding and escrow are the ordinary ones.
import { getJson, postJson, type StateMsg } from "../lib/api";
import { myRooms, saveRoom } from "../host/rooms";
import warmup from "../../../content/warmup.json";

export const SOLO_TITLE = "Solo warm-up";
/** Earlier title: solo rooms a browser opened before the rename are still solo rooms. */
export const isSoloTitle = (t: string | undefined) => t === SOLO_TITLE || t === "[solo demo] Warm-up";
const SOLO_QUESTIONS = 3;

/** Opens a solo room and returns its show id. Throws with the server's words (rooms full, limits). */
export async function openSoloRoom(): Promise<string> {
  // A solo room this browser opened that hasn't started yet: go back to it rather than open
  // another (a visitor may hold only 2 open rooms, and can't end one from here).
  for (const room of myRooms().filter((x) => isSoloTitle(x.title))) {
    const s = await getJson<StateMsg>(`/api/shows/${room.id}`).catch(() => null);
    if (s?.show.status === "lobby") return room.id;
  }
  const r = await postJson<{ show: { id: string }; hostKey: string }>("/api/rooms", {
    title: SOLO_TITLE,
    questions: warmup.questions.slice(0, SOLO_QUESTIONS),
    prizeCkb: warmup.prizeCkb,
    questionSecs: 20,
    maxPlayers: 1,
  });
  saveRoom({ id: r.show.id, title: SOLO_TITLE, key: r.hostKey, at: Date.now() });
  return r.show.id;
}

/** The host key, if this browser opened this show as a solo room. */
export function soloKey(showId: string, show: StateMsg["show"] | undefined): string | null {
  // The solo title too: a host's own 1-seat room opened in this browser is not a solo demo.
  if (!show || show.maxPlayers !== 1 || !isSoloTitle(show.title)) return null;
  return myRooms().find((r) => r.id === showId)?.key ?? null;
}

export interface SoloView {
  ready: boolean; // our prize channel is open
  visible: boolean;
  linked: boolean; // our node is linked to the hub
  answered: boolean; // our answer to the current question is in
  payout: string | undefined; // status of our payout for the current question, if any
  wonCurrent: boolean | null; // after the reveal: did we get it right
}

/** The host call to make now, or null to wait. Pure, so it can be tested. */
export function soloStep(show: StateMsg["show"], v: SoloView, revealedFor: number, revealedAt: number, t: number): "start" | "reveal" | "next" | null {
  if (show.status === "lobby") return v.ready && v.visible && v.linked ? "start" : null;
  if (show.status !== "running") return null;
  if (show.phase === "question") return v.answered ? "reveal" : null; // otherwise the timer locks it
  if (show.phase === "locked") return "reveal";
  if (show.phase === "reveal" && revealedFor === show.currentQ) {
    const waited = t - revealedAt;
    const settled = v.wonCurrent === false || v.payout === "success" || v.payout === "abandoned" || v.payout === "unknown";
    // Give the prize moment time to land; never hang the show on one slow payment (it keeps going).
    return (settled && waited > 4000) || waited > 30_000 ? "next" : null;
  }
  return null;
}

/** Runs the solo room: calls soloStep whenever state changes, sends each call at most once per question and phase. */
export function makeSoloDriver(showId: string, key: string) {
  let sent = "";
  let revealedFor = -1;
  let revealedAt = 0;
  return (show: StateMsg["show"], v: SoloView) => {
    if (show.phase === "reveal" && revealedFor !== show.currentQ) {
      revealedFor = show.currentQ;
      revealedAt = Date.now();
    }
    const step = soloStep(show, v, revealedFor, revealedAt, Date.now());
    if (!step) return;
    const tag = `${step}:${show.status}:${show.phase}:${show.currentQ}`;
    if (tag === sent) return;
    sent = tag;
    postJson(`/api/host/shows/${showId}/${step}`, {}, key).catch(() => {
      sent = ""; // try again on the next state or tick
    });
  };
}
