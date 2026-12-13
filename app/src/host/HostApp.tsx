import { useEffect, useRef, useState } from "react";
import { getJson, postJson, type ShowState, type StateMsg } from "../lib/api";
import { ckb, ms, pct, short } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import ckbFiber from "../../../content/ckb-fiber.json";
import warmup from "../../../content/warmup.json";

const SAMPLES: Record<string, { title: string; prizeCkb: number; questionSecs: number; questions: unknown[] }> = {
  "CKB & Fiber basics": ckbFiber,
  "Warm-up round": warmup,
};

export function HostApp() {
  const [token, setToken] = useState(() => localStorage.getItem("gbam-host-token") ?? "");
  const [authed, setAuthed] = useState(false);
  const [shows, setShows] = useState<ShowState[]>([]);
  const [sel, setSel] = useState<string | null>(() => new URLSearchParams(location.search).get("show"));
  const [err, setErr] = useState("");

  async function load(t = token) {
    try {
      setShows(await getJson<ShowState[]>("/api/host/shows", t));
      setAuthed(true);
      localStorage.setItem("gbam-host-token", t);
      setErr("");
    } catch (e) {
      setAuthed(false);
      setErr((e as Error).message);
    }
  }
  useEffect(() => {
    if (token) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!authed)
    return (
      <div className="host">
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
        >
          <h1>Clink! host console</h1>
          <label>
            Host token
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <button>Open console</button>
          {err && <p className="err">{err}</p>}
        </form>
      </div>
    );

  return (
    <div className="host">
      <header className="host-bar">
        <h1>Clink! host</h1>
        <select value={sel ?? ""} onChange={(e) => setSel(e.target.value || null)}>
          <option value="">+ New show</option>
          {shows.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} · {s.id} · {s.status}
            </option>
          ))}
        </select>
      </header>
      {sel ? (
        <Control id={sel} token={token} />
      ) : (
        <Create
          token={token}
          onCreated={(id) => {
            load();
            setSel(id);
          }}
        />
      )}
    </div>
  );
}

function Create({ token, onCreated }: { token: string; onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("Clink! testnet show");
  const [prize, setPrize] = useState(10);
  const [secs, setSecs] = useState(12);
  const [maxPlayers, setMax] = useState(40);
  const [json, setJson] = useState(JSON.stringify(ckbFiber.questions, null, 1));
  const [err, setErr] = useState("");

  function loadSample(name: string) {
    const s = SAMPLES[name];
    if (!s) return;
    setTitle(s.title);
    setPrize(s.prizeCkb);
    setSecs(s.questionSecs);
    setJson(JSON.stringify(s.questions, null, 1));
  }

  async function create() {
    try {
      const questions = JSON.parse(json);
      const r = await postJson<StateMsg>("/api/host/shows", { title, questions, prizeCkb: prize, questionSecs: secs, maxPlayers }, token);
      onCreated(r.show.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <div className="card wide">
      <h2>New show</h2>
      <p className="fine">
        Creating the show publishes a commitment to the answer key: sha256(questions + answers + secret salt). The salt and key are revealed when the show ends, and the proof page checks them.
      </p>
      <div className="grid2">
        <label>
          Title <input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Sample set
          <select onChange={(e) => loadSample(e.target.value)} defaultValue="">
            <option value="" disabled>
              Load a sample…
            </option>
            {Object.keys(SAMPLES).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          Prize per right answer (CKB) <input type="number" min={1} value={prize} onChange={(e) => setPrize(Number(e.target.value))} />
        </label>
        <label>
          Seconds per question <input type="number" min={5} max={60} value={secs} onChange={(e) => setSecs(Number(e.target.value))} />
        </label>
        <label>
          Player cap <input type="number" min={1} max={200} value={maxPlayers} onChange={(e) => setMax(Number(e.target.value))} />
        </label>
      </div>
      <label>
        Questions (JSON: text, choices[2–4], answer index)
        <textarea rows={14} value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
      </label>
      <button className="big" onClick={create}>
        Create show and publish commitment
      </button>
      {err && <p className="err">{err}</p>}
    </div>
  );
}

interface Stats {
  joins: number;
  reachedReady: number;
  readyShare: number | null;
  timeToReadyMs: { n: number; p50: number | null; p95: number | null };
  stages: Record<string, number>;
  devices: Record<string, number>;
  answers: number;
  correct: number;
  payouts: { total: number; byStatus: Record<string, number>; successRate: number | null; retried: number; keysend: number; latencyMs: { n: number; p50: number | null; p95: number | null; max: number | null } };
  cashedOut: number;
}

function Control({ id, token }: { id: string; token: string }) {
  const [st, setSt] = useState<StateMsg | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [feed, setFeed] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef<Live | null>(null);

  useEffect(() => {
    const l = new Live();
    live.current = l;
    l.on((m: Msg) => {
      if (m.t === "state") setSt(m as StateMsg);
      if (m.t === "payout" && (m.status === "success" || m.status === "abandoned" || m.status === "unknown"))
        setFeed((f) => [`Q${m.q + 1} ${short(m.pubkey, 4)} ${m.status}${m.latencyMs ? ` in ${ms(m.latencyMs)}` : ""}${m.reason ? `: ${m.reason}` : ""}`, ...f].slice(0, 40));
    });
    l.greet({ t: "watch", showId: id });
    const poll = setInterval(() => getJson<Stats>(`/api/host/shows/${id}/stats`, token).then(setStats).catch(() => {}), 3000);
    getJson<Stats>(`/api/host/shows/${id}/stats`, token).then(setStats).catch(() => {});
    return () => {
      l.close();
      clearInterval(poll);
    };
  }, [id, token]);

  async function act(a: "start" | "reveal" | "next" | "end") {
    if (a === "end" && !confirmEnd(st)) return;
    setBusy(true);
    try {
      setSt(await postJson<StateMsg>(`/api/host/shows/${id}/${a}`, {}, token));
      setErr("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!st) return <p className="card">Loading…</p>;
  const s = st.show;
  const joinUrl = `${location.origin}/s/${s.id}`;
  const lastQ = s.currentQ + 1 >= s.total;
  return (
    <div className="control">
      <div className="card wide">
        <h2>
          {s.title} <span className="pill">{s.status}</span> <span className="pill">{s.phase}</span>
        </h2>
        <p className="mono fine">commitment {s.commitment}</p>
        <p>
          Players: <b>{s.players}</b> joined, <b>{s.ready}</b> ready · prize {ckb(s.prize)} CKB · {s.questionSecs}s per question {!s.hubOk && <span className="err">· HUB UNREACHABLE</span>}
        </p>
        {s.escrow?.tranches > 0 && (
          <p className="fine">
            Sponsor escrow: {s.escrow.tranches} tranches, {ckb(s.escrow.total)} CKB · held {ckb(s.escrow.held)} ({s.escrow.heldCount}/{s.escrow.tranches}) · settled{" "}
            {ckb(s.escrow.settled)} · refunded {ckb(s.escrow.refunded)}. Ending the show settles the tranches of questions that paid out and cancels the rest.
          </p>
        )}
        <p className="links">
          <a href={joinUrl} target="_blank" rel="noreferrer">Player link</a> · <a href={`/screen/${s.id}`} target="_blank" rel="noreferrer">Big screen</a> · <a href={`/proof/${s.id}`} target="_blank" rel="noreferrer">Proof page</a>
        </p>
        <div className="row">
          {s.status === "lobby" && (
            <button className="big" disabled={busy} onClick={() => act("start")}>
              Start show
            </button>
          )}
          {s.status === "running" && (s.phase === "question" || s.phase === "locked") && (
            <button className="big" disabled={busy} onClick={() => act("reveal")}>
              Reveal Q{s.currentQ + 1} and pay winners
            </button>
          )}
          {s.status === "running" && s.phase === "reveal" && (
            <button className="big" disabled={busy} onClick={() => act("next")}>
              {lastQ ? "Finish show" : `Next: Q${s.currentQ + 2}`}
            </button>
          )}
          {(s.status === "running" || s.status === "lobby") && (
            <button className="ghost" disabled={busy} onClick={() => act("end")}>
              End now
            </button>
          )}
        </div>
        {err && <p className="err">{err}</p>}
        {st.question && (
          <div className="host-q">
            <b>
              Q{st.question.q + 1}: {st.question.text}
            </b>{" "}
            · {s.answered} answered
            {st.reveal && <span> · answer: {st.question.choices[st.reveal.answer]} · split {st.reveal.counts.join(" / ")}</span>}
          </div>
        )}
      </div>
      {stats && (
        <div className="card wide">
          <h3>Live metrics</h3>
          <div className="stats">
            <Stat k="Joined" v={stats.joins} />
            <Stat k="Reached Ready" v={`${stats.reachedReady} (${pct(stats.readyShare)})`} />
            <Stat k="Time to Ready p50/p95" v={`${ms(stats.timeToReadyMs.p50)} / ${ms(stats.timeToReadyMs.p95)}`} />
            <Stat k="Payouts" v={`${stats.payouts.byStatus.success ?? 0}/${stats.payouts.total} (${pct(stats.payouts.successRate)})`} />
            <Stat k="Payout latency p50/p95" v={`${ms(stats.payouts.latencyMs.p50)} / ${ms(stats.payouts.latencyMs.p95)}`} />
            <Stat k="Retried / keysend" v={`${stats.payouts.retried} / ${stats.payouts.keysend}`} />
            <Stat k="Cashed out" v={stats.cashedOut} />
          </div>
          <p className="fine">
            Stages: {Object.entries(stats.stages).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"} · Devices:{" "}
            {Object.entries(stats.devices).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"} · Payout states:{" "}
            {Object.entries(stats.payouts.byStatus).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"}
          </p>
        </div>
      )}
      <div className="card wide">
        <h3>Payout feed</h3>
        <ul className="feed mono">{feed.length ? feed.map((f, i) => <li key={i}>{f}</li>) : <li className="fine">Nothing yet.</li>}</ul>
      </div>
    </div>
  );
}

function confirmEnd(st: StateMsg | null) {
  // Ending reveals the salt and key; there is no undo. A second click within 4 s confirms.
  const now = Date.now();
  const w = window as unknown as { __gbamEndClick?: number };
  if (w.__gbamEndClick && now - w.__gbamEndClick < 4000) return true;
  w.__gbamEndClick = now;
  alertInline(st ? "Click “End now” again within 4 s to end the show and reveal the answer key." : "");
  return false;
}
function alertInline(msg: string) {
  const el = document.createElement("div");
  el.className = "notice";
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-v">{v}</div>
      <div className="stat-k">{k}</div>
    </div>
  );
}
