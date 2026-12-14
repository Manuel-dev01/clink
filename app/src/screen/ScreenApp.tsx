import { useEffect, useRef, useState } from "react";
import { getJson, type StateMsg } from "../lib/api";
import { ckb, ms, short } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";
import { Avatar, CheckIcon, Shape, Wordmark } from "../lib/brand";
import { clink, unlockFx } from "../lib/fx";
import { QrCode } from "./QrCode";

interface Wave {
  q: number;
  winners: number;
  revealAt: number;
  paid: { latency: number }[];
  failed: number;
}

/** How long the reveal (right answer and split) holds the stage before the payout wave takes over. */
const REVEAL_HOLD_MS = 3500;
/** Coins per row in the payout wave; the room hears one clink per finished row. */
const WAVE_COLS = 6;
const WAVE_MAX_CELLS = 36;
const LOBBY_MAX_COINS = 28;

export function ScreenApp({ showId }: { showId: string }) {
  const [st, setSt] = useState<StateMsg | null>(null);
  const [wave, setWave] = useState<Wave | null>(null);
  const [board, setBoard] = useState<{ name: string; correct: number; won: number }[]>([]);
  const [sound, setSound] = useState(false);
  const live = useRef<Live | null>(null);
  const clock = useServerClock(st?.serverTime);
  const [, tick] = useState(0);

  useEffect(() => {
    const l = new Live();
    live.current = l;
    l.on((m: Msg) => {
      if (m.t === "state") setSt(m as StateMsg);
      if (m.t === "answer_count") setSt((s) => (s && s.show.currentQ === m.q ? { ...s, show: { ...s.show, answered: m.answered } } : s));
      if (m.t === "reveal") setWave({ q: m.q, winners: m.winners, revealAt: Date.now(), paid: [], failed: 0 });
      if (m.t === "payout")
        setWave((w) => {
          if (!w || w.q !== m.q) return w;
          if (m.status === "success") return { ...w, paid: [...w.paid, { latency: m.latencyMs ?? 0 }] };
          if (m.status === "abandoned" || m.status === "unknown") return { ...w, failed: w.failed + 1 };
          return w;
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
        <p role="status">Connecting…</p>
      </div>
    );
  const s = st.show;
  const q = st.question;
  const r = st.reveal;
  const inQuestion = q && s.phase !== "lobby" && s.phase !== "ended";
  const showWave = !!(inQuestion && r && wave && wave.q === q.q && wave.winners > 0 && Date.now() - wave.revealAt >= REVEAL_HOLD_MS);

  return (
    <div className="bs">
      {s.phase === "lobby" && <Lobby st={st} joinUrl={joinUrl} sound={sound} onSound={() => (unlockFx(), setSound(true))} />}

      {inQuestion && !r && <QuestionView st={st} left={s.deadline ? s.deadline - clock() : null} />}

      {inQuestion && r && !showWave && <RevealView st={st} wave={wave && wave.q === q.q ? wave : null} />}

      {showWave && wave && <WaveView st={st} wave={wave} sound={sound} />}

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

function Lobby({ st, joinUrl, sound, onSound }: { st: StateMsg; joinUrl: string; sound: boolean; onSound: () => void }) {
  const s = st.show;
  const coins = Math.min(s.players, LOBBY_MAX_COINS);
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
              {Array.from({ length: coins }, (_, i) => (
                <span key={i} className="bs-coin" style={{ background: `var(--coin-${i % 5})`, animationDelay: `${(i % 12) * 40}ms` }} />
              ))}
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

// ---------------------------------------------------------------- B06 wrap

function EndView({ st, board, proofUrl, showId }: { st: StateMsg; board: { name: string; correct: number; won: number }[]; proofUrl: string; showId: string }) {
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
            <div className="bs-lbl">Top of the room</div>
            <ol className="bs-board">
              {top.map((b, i) => (
                <li key={i} className={i === 0 ? "champ" : ""}>
                  <span className="bs-rank">{i + 1}</span>
                  <Avatar name={b.name} size={64} />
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
        <p className="bs-paper-mute">Every payment, the answer key and its commitment ({short(s.commitment, 6)}), published before the first question.</p>
        {refunded > 0 && <p className="bs-refund">{ckb(refunded)} CKB went back to the sponsor</p>}
      </aside>
    </div>
  );
}

