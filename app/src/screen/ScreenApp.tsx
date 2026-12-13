import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { getJson, type StateMsg } from "../lib/api";
import { ckb, ms, short } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";

interface Wave {
  q: number;
  winners: number;
  revealAt: number;
  paid: { latency: number }[];
  failed: number;
}

export function ScreenApp({ showId }: { showId: string }) {
  const [st, setSt] = useState<StateMsg | null>(null);
  const [wave, setWave] = useState<Wave | null>(null);
  const [board, setBoard] = useState<{ name: string; correct: number; won: number }[]>([]);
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

  const joinUrl = `${location.origin}/s/${showId}`;
  const qr = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(joinUrl);
    q.make();
    return q.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  }, [joinUrl]);

  if (!st) return <div className="screen center">Connecting…</div>;
  const s = st.show;
  const q = st.question;
  const r = st.reveal;

  return (
    <div className="screen">
      <header className="screen-bar">
        <span className="logo-sm">Clink!</span>
        <span>{s.title}</span>
        <span>
          {s.players} players · {s.ready} ready
        </span>
      </header>

      {s.phase === "lobby" && (
        <div className="screen-lobby">
          <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} />
          <div>
            <h1>Join now</h1>
            <p className="huge mono">{joinUrl.replace(/^https?:\/\//, "")}</p>
            <p className="big-t">
              <b>{ckb(s.prize)} CKB</b> for every right answer, paid in about a second.
            </p>
            <p>
              {s.total} questions · {s.questionSecs} s each · nothing to install
            </p>
            <PoolBadge escrow={s.escrow} big />
            <p className="fine mono">answer key committed: {short(s.commitment, 10)}</p>
          </div>
        </div>
      )}

      {q && s.phase !== "lobby" && s.phase !== "ended" && (
        <div className="screen-q">
          <div className="qhead big-t">
            <span>
              Question {q.q + 1} / {s.total}
            </span>
            {s.phase === "question" && s.deadline && <span className="count">{Math.max(0, Math.ceil((s.deadline - clock()) / 1000))}</span>}
            <span>{s.answered} answered</span>
          </div>
          <h1 className="qtext">{q.text}</h1>
          <div className={`choices n${q.choices.length}`}>
            {q.choices.map((c, i) => {
              const total = r ? r.counts.reduce((a, b) => a + b, 0) || 1 : 1;
              return (
                <div key={i} className={`choice c${i} ${r ? (r.answer === i ? "right" : "dim") : ""}`}>
                  <span>{c}</span>
                  {r && (
                    <>
                      <div className="bar" style={{ width: `${(100 * r.counts[i]) / total}%` }} />
                      <small>{r.counts[i]}</small>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          {r && wave && wave.q === q.q && <WaveView wave={wave} prize={s.prize} />}
        </div>
      )}

      {s.phase === "ended" && (
        <div className="screen-end">
          <h1>That's the show!</h1>
          <ol className="board">
            {board.map((b, i) => (
              <li key={i}>
                <span>{b.name}</span>
                <span>
                  {b.correct} right · {ckb(b.won)} CKB
                </span>
              </li>
            ))}
          </ol>
          <p>
            Every payment, the answer key and its commitment: <b className="mono">{location.host}/proof/{showId}</b>
          </p>
        </div>
      )}
    </div>
  );
}

function WaveView({ wave, prize }: { wave: Wave; prize: number }) {
  const n = wave.paid.length;
  const last = n ? Math.max(...wave.paid.map((p) => p.latency)) : null;
  return (
    <div className="wave">
      <div className="dots">
        {Array.from({ length: wave.winners }, (_, i) => (
          <span key={i} className={i < n ? "dot paid" : "dot"} />
        ))}
      </div>
      <p className="big-t">
        {wave.winners === 0 ? (
          "Nobody got this one!"
        ) : (
          <>
            <b>
              {n}/{wave.winners}
            </b>{" "}
            winners paid {ckb(prize)} CKB{last != null && n === wave.winners ? ` in ${ms(last)}` : "…"}
            {wave.failed > 0 && <span className="err"> · {wave.failed} failed</span>}
          </>
        )}
      </p>
    </div>
  );
}
