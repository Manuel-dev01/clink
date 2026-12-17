import { useEffect, useRef, useState } from "react";
import { getJson, withRoster, type BoardMsg, type Person, type StateMsg } from "../lib/api";
import { ckb, ms, short } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";
import { Avatar, CheckIcon, coinColour, initial, Shape, Wordmark } from "../lib/brand";
import { clink, unlockFx } from "../lib/fx";
import { QrCode } from "./QrCode";
import { fmtCountdown, sayCountdown, untilStart } from "../lib/countdown";

interface Wave {
  q: number;
  winners: number;
  revealAt: number;
  paid: { latency: number }[];
  failed: number;
  /** when the last winner's payout finished (paid or failed) */
  doneAt: number | null;
}
interface EndRow {
  name: string;
  k?: string;
  correct: number;
  won: number;
}
interface Cheer extends Person {
  id: number;
}

/** How long the reveal (right answer and split) holds the stage before the payout wave takes over. */
const REVEAL_HOLD_MS = 3500;
/** Coins per row in the payout wave; the room hears one clink per finished row. */
const WAVE_COLS = 6;
const WAVE_MAX_CELLS = 36;
const LOBBY_MAX_COINS = 28;
/** Between rounds: the board takes the stage this long after the payout wave finishes… */
const BOARD_AFTER_WAVE_MS = 4000;
/** …or this long after the reveal if some payouts are still pending (held for offline players). */
const BOARD_LATEST_MS = 20_000;
/** Cheers on screen at once, and how long each stays. */
const CHEERS_MAX = 3;
const CHEER_MS = 4500;

export function ScreenApp({ showId }: { showId: string }) {
  const [st, setSt] = useState<StateMsg | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    // The same state the socket sends, over plain HTTP: shown at once if the socket is slow to connect
    // (the socket's own state replaces it as soon as it arrives).
    getJson<StateMsg>(`/api/shows/${showId}`)
      .then((m) => setSt((prev) => prev ?? withRoster(m, null)))
      .catch((e) => /no such show/i.test((e as Error).message) && setMissing(true));
  }, [showId]);
  const [wave, setWave] = useState<Wave | null>(null);
  const [board, setBoard] = useState<EndRow[]>([]);
  const [between, setBetween] = useState<BoardMsg | null>(null);
  const [cheers, setCheers] = useState<Cheer[]>([]);
  const [sound, setSound] = useState(false);
  const soundRef = useRef(false);
  soundRef.current = sound;
  /** Local time we first saw each reveal (for a screen opened or reloaded mid-reveal). */
  const seenReveal = useRef<{ q: number; at: number } | null>(null);
  const live = useRef<Live | null>(null);
  const clock = useServerClock(st?.serverTime);
  const [, tick] = useState(0);

  useEffect(() => {
    const l = new Live();
    live.current = l;
    l.on((m: Msg) => {
      if (m.t === "state") setSt((prev) => withRoster(m as StateMsg, prev));
      if (m.t === "leaderboard" && m.showId === showId) setBetween(m as BoardMsg);
      if (m.t === "cheer") {
        const c: Cheer = { name: m.name, k: m.k, id: Date.now() + Math.random() };
        setCheers((cs) => [...cs, c].slice(-CHEERS_MAX));
        setTimeout(() => setCheers((cs) => cs.filter((x) => x.id !== c.id)), CHEER_MS);
        // A glass clink: higher and softer than the payout coin. Only once the room's sound is on.
        if (soundRef.current) clink(0.16, 1.35);
      }
      if (m.t === "answer_count") setSt((s) => (s && s.show.currentQ === m.q ? { ...s, show: { ...s.show, answered: m.answered } } : s));
      if (m.t === "reveal") setWave({ q: m.q, winners: m.winners, revealAt: Date.now(), paid: [], failed: 0, doneAt: m.winners === 0 ? Date.now() : null });
      if (m.t === "payout")
        setWave((w) => {
          if (!w || w.q !== m.q) return w;
          let next = w;
          if (m.status === "success") next = { ...w, paid: [...w.paid, { latency: m.latencyMs ?? 0 }] };
          else if (m.status === "abandoned" || m.status === "unknown") next = { ...w, failed: w.failed + 1 };
          else return w;
          return next.paid.length + next.failed >= next.winners && !next.doneAt ? { ...next, doneAt: Date.now() } : next;
        });
      if (m.t === "show_end") getJson<typeof board>(`/api/shows/${showId}/leaderboard`).then(setBoard).catch(() => {});
    });
    l.greet({ t: "watch", showId });
    const id = setInterval(() => tick((x) => x + 1), 250);
    return () => {
      l.close();
      clearInterval(id);
    };
  }, [showId]);

  useEffect(() => {
    if (st?.show.phase === "ended") getJson<typeof board>(`/api/shows/${showId}/leaderboard`).then(setBoard).catch(() => {});
  }, [st?.show.phase, showId]);

  // Browsers only play audio after a gesture: any click or key press on this screen turns the payout clink on.
  useEffect(() => {
    if (sound) return;
    const on = () => {
      unlockFx();
      setSound(true);
    };
    window.addEventListener("pointerdown", on);
    window.addEventListener("keydown", on);
    return () => {
      window.removeEventListener("pointerdown", on);
      window.removeEventListener("keydown", on);
    };
  }, [sound]);

  const joinUrl = `${location.origin}/s/${showId}`;
  const proofUrl = `${location.origin}/proof/${showId}`;

  if (!st)
    return (
      <div className="bs bs-wait">
        <Wordmark size={64} />
        <p role="status">{missing ? "There's no show with this code. Check the link on the host's page." : "Connecting…"}</p>
      </div>
    );
  const s = st.show;
  const q = st.question;
  const r = st.reveal;
  const inQuestion = q && s.phase !== "lobby" && s.phase !== "ended";
  if (r && q && seenReveal.current?.q !== q.q) seenReveal.current = { q: q.q, at: Date.now() };
  const w = wave && q && wave.q === q.q ? wave : null;
  const t = Date.now();
  // Between rounds: once the payout wave has finished (or right after the reveal if nobody won),
  // or after a cap if prizes are still held for players who went offline.
  const boardReady = !!(inQuestion && r && between && between.afterQ === q.q && between.ranked > 0);
  const showBoard =
    boardReady &&
    (w
      ? t - w.revealAt >= REVEAL_HOLD_MS && ((w.doneAt != null && t - w.doneAt >= (w.winners ? BOARD_AFTER_WAVE_MS : 0)) || t - w.revealAt >= BOARD_LATEST_MS)
      : t - (seenReveal.current?.at ?? t) >= REVEAL_HOLD_MS);
  const showWave = !!(inQuestion && r && w && w.winners > 0 && t - w.revealAt >= REVEAL_HOLD_MS) && !showBoard;

  return (
    <div className="bs">
      {s.phase === "lobby" && <Lobby st={st} joinUrl={joinUrl} sound={sound} onSound={() => (unlockFx(), setSound(true))} now={clock()} />}

      {inQuestion && !r && <QuestionView st={st} left={s.deadline ? s.deadline - clock() : null} />}

      {inQuestion && r && !showWave && !showBoard && <RevealView st={st} wave={w} />}

      {showWave && wave && <WaveView st={st} wave={wave} sound={sound} />}

      {showBoard && between && <BoardView st={st} board={between} />}

      {cheers.length > 0 && (
        <ul className="bs-cheers" aria-live="polite" aria-label="Cheers">
          {cheers.map((c) => (
            <li key={c.id} className="bs-cheer">
              <Avatar name={c.name} colourKey={c.k} size={64} />
              <span>
                <b>{c.name}</b> cheers the room
              </span>
              <GlassesIcon />
            </li>
          ))}
        </ul>
      )}

      {!inQuestion && s.phase !== "lobby" && s.phase !== "ended" && (
        <div className="bs-stage">
          <TopBar st={st} />
        </div>
      )}

      {s.phase === "ended" && <EndView st={st} board={board} proofUrl={proofUrl} showId={showId} />}
    </div>
  );
}

/** Title with its last word set in gold italic, the way the stage designs it. */
function Title({ text }: { text: string }) {
  const t = text.trim();
  const i = t.lastIndexOf(" ");
  if (i <= 0) return <>{t}</>;
  return (
    <>
      {t.slice(0, i)} <i>{t.slice(i + 1)}</i>
    </>
  );
}

/** Link text with the show id picked out in coin yellow. */
function UrlText({ url, id }: { url: string; id: string }) {
  const bare = url.replace(/^https?:\/\//, "");
  const at = bare.lastIndexOf(id);
  if (at < 0) return <>{bare}</>;
  return (
    <>
      {bare.slice(0, at)}
      <span className="bs-id">{id}</span>
    </>
  );
}

function TopBar({ st, right }: { st: StateMsg; right?: React.ReactNode }) {
  const s = st.show;
  const q = st.question;
  return (
    <header className="bs-top">
      <Wordmark size={48} />
      {q ? (
        <b>
          Question {q.q + 1} of {s.total}
        </b>
      ) : (
        <b>{s.title}</b>
      )}
      <span className="bs-mute">{ckb(s.prize)} CKB for every right answer</span>
      {right && <span className="bs-top-r">{right}</span>}
    </header>
  );
}

function Answered({ st }: { st: StateMsg }) {
  return (
    <>
      <b className="tnum">{st.show.answered}</b> <span className="bs-mute">of {st.show.players} answered</span>
    </>
  );
}

// ---------------------------------------------------------------- B01 lobby

function Lobby({ st, joinUrl, sound, onSound, now }: { st: StateMsg; joinUrl: string; sound: boolean; onSound: () => void; now: number }) {
  const s = st.show;
  // Newest joiners first, with their initials; plain coins only if the names haven't arrived.
  const people = (st.roster?.people ?? []).slice(0, LOBBY_MAX_COINS);
  const coins = st.roster ? people.length : Math.min(s.players, LOBBY_MAX_COINS);
  const left = untilStart(s.startsAt, now);
  return (
    <div className="bs-split">
      <section className="bs-left bs-photo bs-photo-crowd">
        <div className="bs-row">
          <Wordmark size={56} />
          <button type="button" className="bs-sound" aria-pressed={sound} onClick={onSound}>
            {sound ? "Sound on" : "Sound off · click to turn on"}
          </button>
          <span className="bs-testnet">TESTNET</span>
        </div>
        <h1 className="bs-title serif">
          <Title text={s.title} />
        </h1>
        <div className="bs-chips">
          <PoolBadge escrow={s.escrow} big />
          <span className="bs-chip">
            {s.total} questions · {ckb(s.prize)} CKB each
          </span>
        </div>
        <div className="bs-lobby-foot">
          {s.players > 0 && (
            <div className="bs-coins" aria-hidden>
              {st.roster
                ? people.map((x, i) => (
                    <span key={`${x.k}${i}`} className="bs-coin" style={{ background: coinColour(x.k), animationDelay: `${(i % 12) * 40}ms` }}>
                      {initial(x.name)}
                    </span>
                  ))
                : Array.from({ length: coins }, (_, i) => <span key={i} className="bs-coin" style={{ background: `var(--coin-${i % 5})`, animationDelay: `${(i % 12) * 40}ms` }} />)}
              {s.players > coins && <span className="bs-more tnum">+{s.players - coins}</span>}
            </div>
          )}
          <div className="bs-stats">
            <div>
              <div className="bs-num serif tnum">{s.players}</div>
              <div className="bs-lbl">in the room</div>
            </div>
            <div>
              <div className="bs-num serif tnum">{s.ready}</div>
              <div className="bs-lbl">ready to win</div>
            </div>
            {left != null ? (
              <div role="timer" aria-label={`Starts in ${sayCountdown(left)}`}>
                <div className="bs-num serif tnum gold" aria-hidden>
                  {fmtCountdown(left)}
                </div>
                <div className="bs-lbl" aria-hidden>
                  until we start
                </div>
              </div>
            ) : (
              s.startsAt != null && (
                <div>
                  <div className="bs-num bs-num-sm serif gold">Any moment</div>
                  <div className="bs-lbl">until we start</div>
                </div>
              )
            )}
          </div>
          <p className="bs-commit">answer key committed: {short(s.commitment, 10)}</p>
        </div>
      </section>
      <aside className="bs-paper">
        <h2 className="bs-paper-h serif">
          Scan to <i>play.</i>
        </h2>
        <QrCode text={joinUrl} label="QR code for the show link" className="bs-qr" />
        <div>
          <div className="bs-paper-mute">or go to</div>
          <div className="bs-url">
            <UrlText url={joinUrl} id={s.id} />
          </div>
        </div>
        <p className="bs-paper-mute">
          {s.questionSecs} seconds a question. Nothing to install.
        </p>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- B02 question

function QuestionView({ st, left }: { st: StateMsg; left: number | null }) {
  const s = st.show;
  const q = st.question!;
  const counting = s.phase === "question" && left != null;
  const secs = counting ? Math.max(0, Math.ceil(left / 1000)) : 0;
  const frac = counting && s.questionSecs > 0 ? Math.max(0, Math.min(1, left / 1000 / s.questionSecs)) : 0;
  return (
    <div className="bs-stage">
      <TopBar st={st} right={<Answered st={st} />} />
      <div className="bs-q">
        <h1 className={`bs-qtext serif${q.text.length > 90 ? " long" : ""}`}>{q.text}</h1>
        <div className={`bs-ring${secs <= 3 ? " hot" : ""}`} style={{ "--p": `${frac * 100}%` } as React.CSSProperties} role="timer" aria-live="off">
          <div>
            {counting ? (
              <>
                <div className="bs-ring-n tnum">{secs}</div>
                <div className="bs-ring-l">seconds</div>
              </>
            ) : (
              <div className="bs-ring-l">time's up</div>
            )}
          </div>
        </div>
      </div>
      <div className={`bs-choices n${q.choices.length}`}>
        {q.choices.map((c, i) => (
          <div key={i} className="bs-choice">
            <span className="bs-shape">
              <Shape i={i} size={40} />
            </span>
            <span>{c}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- B03 reveal

function RevealView({ st, wave }: { st: StateMsg; wave: Wave | null }) {
  const q = st.question!;
  const r = st.reveal!;
  const total = r.counts.reduce((a, b) => a + b, 0);
  const max = Math.max(1, ...r.counts);
  const winners = wave ? wave.winners : r.counts[r.answer] ?? 0;
  return (
    <div className="bs-stage">
      <TopBar st={st} right={<Answered st={st} />} />
      <div className="bs-rv-head">
        <h1 className="bs-rv-q serif">{q.text}</h1>
        <div className="bs-rv-a">
          <div className="bs-mute">Right answer</div>
          <div className="bs-rv-ans serif">{q.choices[r.answer]}</div>
        </div>
      </div>
      <div className="bs-rv-rows">
        {q.choices.map((c, i) => {
          const right = r.answer === i;
          const pc = total ? Math.round((100 * r.counts[i]) / total) : 0;
          return (
            <div key={i} className={`bs-rv-row${right ? " right" : ""}`}>
              <span className="bs-shape">{right ? <CheckIcon size={44} colour="var(--gold)" /> : <Shape i={i} size={36} />}</span>
              <span className="bs-rv-c">{c}</span>
              <span className="bs-bar">
                <span style={{ width: `${(100 * r.counts[i]) / max}%` }} />
              </span>
              <span className="bs-rv-pc tnum" title={`${r.counts[i]} answers`}>
                {pc}%
              </span>
            </div>
          );
        })}
      </div>
      <p className="bs-rv-foot">
        {winners === 0 ? (
          <b>Nobody got this one!</b>
        ) : (
          <>
            <span className="bs-dot" aria-hidden />
            <b>
              {winners} {winners === 1 ? "player" : "players"} got it.
            </b>
            {wave && <span className="bs-mute">Paying them now.</span>}
          </>
        )}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- B04 payout wave

function median(xs: number[]) {
  if (!xs.length) return null;
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2);
}

function WaveView({ st, wave, sound }: { st: StateMsg; wave: Wave; sound: boolean }) {
  const s = st.show;
  const q = st.question!;
  const r = st.reveal!;
  const n = wave.paid.length;
  const lat = wave.paid.map((p) => p.latency);
  const slowest = n ? Math.max(...lat) : null;
  const sending = Math.max(0, wave.winners - n - wave.failed);

  // One soft clink per finished row of coins (and for the last coin), not one per payout.
  const rows = Math.floor(n / WAVE_COLS) + (n > 0 && n === wave.winners - wave.failed && n % WAVE_COLS ? 1 : 0);
  const heard = useRef(0);
  useEffect(() => {
    if (!sound) return;
    if (rows > heard.current) clink(0.18, 0.92 + Math.min(rows, 8) * 0.03);
    heard.current = rows;
  }, [rows, sound]);

  // Cells: paid in arrival order, then failed, then still sending. Capped so a big room still fits.
  type Cell = { k: "paid"; latency: number } | { k: "failed" } | { k: "sending" };
  const all: Cell[] = [
    ...wave.paid.map((p) => ({ k: "paid" as const, latency: p.latency })),
    ...Array.from({ length: wave.failed }, () => ({ k: "failed" as const })),
    ...Array.from({ length: sending }, () => ({ k: "sending" as const })),
  ];
  const cells = all.length > WAVE_MAX_CELLS ? all.slice(0, WAVE_MAX_CELLS - 1) : all;
  const hidden = all.length - cells.length;

  return (
    <div className="bs-stage bs-photo bs-photo-bokeh">
      <div className="bs-wv-head">
        <div>
          <div className="bs-wv-clink serif">Clink!</div>
          <div className="bs-wv-sub">
            {n === 0 ? `Paying ${wave.winners} ${wave.winners === 1 ? "winner" : "winners"}…` : `${n} ${n === 1 ? "player" : "players"} just got paid`}
          </div>
        </div>
        <div className="bs-wv-amt serif tnum">
          {ckb(n * s.prize)}
          <span>CKB</span>
        </div>
        <dl className="bs-wv-stats">
          <dt>median</dt>
          <dd className="gold tnum">{ms(median(lat))}</dd>
          <dt>slowest</dt>
          <dd className="tnum">{ms(slowest)}</dd>
          {sending > 0 && (
            <>
              <dt>still sending</dt>
              <dd className="soft tnum">{sending}</dd>
            </>
          )}
          {wave.failed > 0 && (
            <>
              <dt>failed</dt>
              <dd className="bad tnum">{wave.failed}</dd>
            </>
          )}
        </dl>
      </div>
      <div className="bs-wv-ans">
        Question {q.q + 1}: <b>{q.choices[r.answer]}</b>
      </div>
      <div className="bs-wave" aria-live="polite" aria-label={`${n} of ${wave.winners} winners paid`}>
        {cells.map((c, i) =>
          c.k === "paid" ? (
            <div key={i} className="bs-cell paid">
              <span className="bs-cell-coin" aria-hidden />
              <div>
                <div className="bs-cell-a tnum">+{ckb(s.prize)} CKB</div>
                <div className="bs-cell-t tnum">{ms(c.latency)}</div>
              </div>
            </div>
          ) : c.k === "failed" ? (
            <div key={i} className="bs-cell failed">
              <span className="bs-cell-ring" aria-hidden>
                !
              </span>
              <div className="bs-cell-t">failed</div>
            </div>
          ) : (
            <div key={i} className="bs-cell sending">
              <span className="bs-cell-ring" aria-hidden>
                ◷
              </span>
              <div className="bs-cell-t">sending…</div>
            </div>
          ),
        )}
        {hidden > 0 && <div className="bs-cell more tnum">+{hidden} more</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- B05 between rounds

function BoardView({ st, board }: { st: StateMsg; board: BoardMsg }) {
  const s = st.show;
  const q = st.question!;
  const left = Math.max(0, s.total - q.q - 1);
  return (
    <div className="bs-stage bs-between">
      <section className="bs-bt-main">
        <div className="bs-mute">After question {q.q + 1}</div>
        <h1 className="bs-bt-h serif">
          Top of the <i>room</i>
        </h1>
        <ol className="bs-bt-rows">
          {board.top.map((b) => (
            <li key={b.rank} className={b.rank === 1 ? "champ" : ""}>
              <span className="bs-rank tnum">{b.rank}</span>
              <Avatar name={b.name} colourKey={b.k} size={76} />
              <span className="bs-bname">{b.name}</span>
              <span className="bs-bt-avg tnum">{b.avgMs != null ? `avg ${ms(b.avgMs)}` : ""}</span>
              <span className="bs-bwon tnum">{ckb(b.won)}</span>
            </li>
          ))}
        </ol>
        <p className="bs-bt-foot">Score is CKB won. Ties go to the faster answers.</p>
      </section>
      <aside className="bs-bt-side bs-photo">
        <div>
          <div className="bs-mute">Paid so far</div>
          <div className="bs-bt-paid serif tnum">{ckb(board.paid.amount)}</div>
          <div>
            CKB across {board.paid.count} payout{board.paid.count === 1 ? "" : "s"}
          </div>
        </div>
        <div>
          <div className="bs-mute">Still to win</div>
          {left > 0 ? (
            <>
              <div className="bs-bt-left serif tnum">{ckb(s.prize)} CKB</div>
              <div>
                each, over {left} question{left === 1 ? "" : "s"}
              </div>
            </>
          ) : (
            <div className="bs-bt-last">That was the last question.</div>
          )}
        </div>
      </aside>
    </div>
  );
}

function GlassesIcon() {
  return (
    <svg className="bs-cheer-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M8 2h5l-1 8a3 3 0 0 1-3 0L8 2zM10.5 10v8M8 22h5M16 4h5l-1 8a3 3 0 0 1-3 0l-1-8zM18.5 12v6M16 22h5" />
    </svg>
  );
}

// ---------------------------------------------------------------- B06 wrap

function EndView({ st, board, proofUrl, showId }: { st: StateMsg; board: EndRow[]; proofUrl: string; showId: string }) {
  const s = st.show;
  const top = board.slice(0, 5);
  const rest = board.slice(5);
  const refunded = s.escrow?.tranches ? s.escrow.refunded : 0;
  return (
    <div className="bs-split">
      <section className="bs-left bs-photo bs-photo-bokeh">
        <Wordmark size={56} />
        <h1 className="bs-wrap-h serif">
          That's the <i>show!</i>
        </h1>
        {board.length > 0 && (
          <>
            <div className="bs-lbl bs-lbl-1">{s.title}: top of the room</div>
            <ol className="bs-board">
              {top.map((b, i) => (
                <li key={i} className={i === 0 ? "champ" : ""}>
                  <span className="bs-rank">{i + 1}</span>
                  <Avatar name={b.name} colourKey={b.k} size={64} />
                  <span className="bs-bname">{b.name}</span>
                  <span className="bs-bright">{b.correct} right</span>
                  <span className="bs-bwon tnum">{ckb(b.won)} CKB</span>
                </li>
              ))}
            </ol>
            {rest.length > 0 && (
              <ol className="bs-board-rest" start={6}>
                {rest.map((b, i) => (
                  <li key={i}>
                    <span className="bs-rank">{i + 6}</span>
                    <span className="bs-bname">{b.name}</span>
                    <span className="bs-bwon tnum">
                      {b.correct} right · {ckb(b.won)} CKB
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </>
        )}
      </section>
      <aside className="bs-paper">
        <h2 className="bs-paper-h bs-paper-h-sm serif">
          Check every payout <i>yourself.</i>
        </h2>
        <QrCode text={proofUrl} label="QR code for the proof page" className="bs-qr bs-qr-sm" />
        <div className="bs-url bs-url-sm">
          <UrlText url={proofUrl} id={showId} />
        </div>
        <p className="bs-paper-mute">Every payment and the answer key. Its commitment ({short(s.commitment, 6)}) was published before the first question.</p>
        {refunded > 0 && <p className="bs-refund">{ckb(refunded)} CKB went back to the sponsor</p>}
      </aside>
    </div>
  );
}

