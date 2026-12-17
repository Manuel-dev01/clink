import { useEffect, useRef, useState } from "react";
import { getJson, postJson, type ShowState, type StateMsg } from "../lib/api";
import { ckb, ms, pct, short } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { useServerClock } from "../lib/clock";
import { CheckIcon, CrossIcon, Shape, WarnIcon, Wordmark, coinColour } from "../lib/brand";
import { fmtCountdown, untilStart } from "../lib/countdown";
import ckbFiber from "../../../content/ckb-fiber.json";
import warmup from "../../../content/warmup.json";
import { Reports } from "./Reports";
import { QuestionEditor, blankQ, fromDraft, problem, toDraft, type DraftQ } from "./QuestionEditor";
import { clearDraft, hostLink, loadDraft, myRooms, saveDraft, saveRoom, takeKeyFromUrl, type Room } from "./rooms";

const SAMPLES: Record<string, { title: string; prizeCkb: number; questionSecs: number; questions: unknown[] }> = {
  "CKB & Fiber basics": ckbFiber,
  "Warm-up round": warmup,
};

/**
 * /host: open a room and run it, no account. Each room has its own host key, kept in this browser.
 * /host?operator: the operator's console (HOST_TOKEN), which sees and controls every show.
 */
export function HostApp() {
  return new URLSearchParams(location.search).has("operator") ? <OperatorApp /> : <RoomsApp />;
}

function RoomsApp() {
  const [rooms, setRooms] = useState<Room[]>(() => {
    const fromLink = takeKeyFromUrl();
    const saved = myRooms();
    return fromLink && !saved.some((r) => r.id === fromLink.id) ? [fromLink, ...saved] : saved;
  });
  const [sel, setSel] = useState<string | null>(() => new URLSearchParams(location.search).get("show"));
  const room = rooms.find((r) => r.id === sel);

  function open(id: string | null) {
    setSel(id);
    history.replaceState(null, "", id ? `/host?show=${id}` : "/host"); // a reload comes back to the same room
    window.scrollTo(0, 0);
  }

  return (
    <div className="hc">
      <header className="hc-bar">
        <a href="/" aria-label="Clink! home">
          <Wordmark size={22} />
        </a>
        <span className="hc-bar-host">Host</span>
        {rooms.length > 0 && (
          <label className="hc-pick">
            <span className="hc-sr">Your rooms</span>
            <select className="hc-input hc-select" value={room ? room.id : ""} onChange={(e) => open(e.target.value || null)}>
              <option value="">+ New show</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title} · {r.id}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {sel && !room ? (
        <div className="hc-main" role="alert">
          <h1 className="hc-h serif">You need the host link</h1>
          <p className="hc-p">This browser didn't open show {sel}, so it can't run it. Open the private host link you saved, or go back to the browser you created the show in.</p>
          <div className="hc-actions">
            <button className="c-btn" onClick={() => open(null)}>
              Create a new show
            </button>
            <a className="c-btn ghost" href={`/s/${sel}`}>
              Join as a player
            </a>
          </div>
        </div>
      ) : room ? (
        <Control key={room.id} id={room.id} token={room.key} hostUrl={hostLink(room.id, room.key)} />
      ) : (
        <Create
          onCreated={(id, title, key) => {
            const r = { id, title, key: key!, at: Date.now() };
            saveRoom(r);
            setRooms((all) => [r, ...all.filter((x) => x.id !== id)]);
            open(id);
          }}
        />
      )}
    </div>
  );
}

function OperatorApp() {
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
      <div className="hc hc-login">
        <form
          className="hc-login-card"
          onSubmit={(e) => {
            e.preventDefault();
            load();
          }}
        >
          <Wordmark size={30} />
          <h1 className="hc-h serif">Host console</h1>
          <label className="hc-field">
            <span className="hc-label">Host token</span>
            <input className="hc-input" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <button className="c-btn hc-wide">Open console</button>
          {err && (
            <p className="hc-err" role="alert">
              {err}
            </p>
          )}
        </form>
      </div>
    );

  return (
    <div className="hc">
      <header className="hc-bar">
        <Wordmark size={22} />
        <span className="hc-bar-host">Host</span>
        <label className="hc-pick">
          <span className="hc-sr">Show</span>
          <select className="hc-input hc-select" value={sel ?? ""} onChange={(e) => setSel(e.target.value || null)}>
            <option value="">+ New show</option>
            {shows.map((s) => (
              <option key={s.id} value={s.id}>
                {s.title} · {s.id} · {s.status}
              </option>
            ))}
          </select>
        </label>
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

// ---------------------------------------------------------------- shared bits

type Step = "setup" | "ready" | "live" | "wrap";
const STEPS: { k: Step; label: string }[] = [
  { k: "setup", label: "Set up" },
  { k: "ready", label: "Ready check" },
  { k: "live", label: "Live" },
  { k: "wrap", label: "Wrap" },
];

/** Where the show is, as a progress indicator (not navigation: the show's status decides the step). */
function Steps({ current }: { current: Step }) {
  const at = STEPS.findIndex((s) => s.k === current);
  return (
    <ol className="hc-steps" aria-label="Show progress">
      {STEPS.map((s, i) => (
        <li key={s.k} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>
          <span className="hc-step-n">{i < at ? <CheckIcon size={12} colour="var(--ink)" /> : i + 1}</span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function SubBar({ title, chip, tag, step }: { title: string; chip?: React.ReactNode; tag?: string; step: Step }) {
  return (
    <div className="hc-sub">
      <h1 className="hc-title">{title}</h1>
      {chip}
      {tag && <span className="c-tag">{tag}</span>}
      <Steps current={step} />
    </div>
  );
}

/** A number box that can be cleared and retyped: it keeps what is typed, reports valid numbers as they come,
 *  and snaps to the allowed range when the box loses focus. (A plain controlled number input turns an empty box
 *  into 0, so typing 6 after clearing gave "06".) */
function NumInput({ value, onValue, min, max, decimals = false }: { value: number; onValue: (n: number) => void; min: number; max: number; decimals?: boolean }) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);
  const ok = decimals ? /^\d*\.?\d*$/ : /^\d*$/;
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  return (
    <input
      className="hc-input"
      type="text"
      inputMode={decimals ? "decimal" : "numeric"}
      value={text}
      onFocus={(e) => {
        focused.current = true;
        e.target.select();
      }}
      onChange={(e) => {
        const t = e.target.value.trim();
        if (!ok.test(t)) return;
        setText(t);
        const n = Number(t);
        if (t !== "" && t !== "." && Number.isFinite(n) && n >= min && n <= max) onValue(n);
      }}
      onBlur={() => {
        focused.current = false;
        const n = Number(text);
        const v = text === "" || text === "." || !Number.isFinite(n) ? value : clamp(n);
        onValue(v);
        setText(String(v));
      }}
    />
  );
}

function Field({ label, hint, children, className = "" }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`hc-field ${className}`}>
      <span className="hc-label">{label}</span>
      {children}
      {hint && <span className="hc-hint">{hint}</span>}
    </label>
  );
}

function Check({ ok, warn = false, title, children, aside }: { ok: boolean; warn?: boolean; title: React.ReactNode; children?: React.ReactNode; aside?: React.ReactNode }) {
  const kind = ok ? "ok" : warn ? "warn" : "bad";
  return (
    <div className={`hc-check ${kind}`}>
      <span className="hc-check-i" aria-hidden>
        {ok ? <CheckIcon size={15} /> : warn ? "!" : <CrossIcon size={13} colour="#fff" />}
      </span>
      <div className="hc-check-b">
        <div className="hc-check-t">{title}</div>
        {children && <div className="hc-check-d">{children}</div>}
      </div>
      {aside && <span className="hc-check-a">{aside}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- scheduled start

/** epoch ms -> the value of an <input type="datetime-local"> (the host's local time). */
const toLocalInput = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
/** <input type="datetime-local"> value (local time) -> epoch ms (UTC), or null when empty/invalid. */
function fromLocalInput(v: string): number | null {
  if (!v) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : null;
}
const localTime = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" });
const SCHEDULE_NOTE = "Players and the big screen see a countdown. It never starts the show: you still press Start.";

// ---------------------------------------------------------------- set up (new show)

interface Limits {
  enabled: boolean;
  maxQuestions: number;
  maxPrizeCkb: number;
  maxPlayers: number;
}
const OPERATOR_LIMITS: Limits = { enabled: true, maxQuestions: 100, maxPrizeCkb: 1_000_000, maxPlayers: 200 };
const ROOM_LIMITS: Limits = { enabled: true, maxQuestions: 10, maxPrizeCkb: 10, maxPlayers: 20 }; // until the server's own arrive

/** With a token: the operator's form. Without: anyone opening a room, within the server's limits. */
function Create({ token, onCreated }: { token?: string; onCreated: (id: string, title: string, hostKey?: string) => void }) {
  const [draft] = useState(() => (token ? null : loadDraft())); // what this browser had typed before a reload
  const [title, setTitle] = useState(draft?.title ?? (token ? "Clink! testnet show" : ""));
  const [prize, setPrize] = useState(draft?.prize ?? 10);
  const [secs, setSecs] = useState(draft?.secs ?? 15);
  const [maxPlayers, setMax] = useState(draft?.maxPlayers ?? (token ? 40 : 20));
  const [startAt, setStartAt] = useState(draft?.startAt ?? "");
  const [qs, setQs] = useState<DraftQ[]>(() => draft?.qs ?? [blankQ()]);
  const [json, setJson] = useState<string | null>(null); // the JSON box's text while it's being edited
  const [jsonErr, setJsonErr] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [limits, setLimits] = useState<Limits>(token ? OPERATOR_LIMITS : ROOM_LIMITS);
  useEffect(() => {
    if (!token) getJson<Limits>("/api/rooms/limits").then(setLimits).catch(() => {});
  }, [token]);
  useEffect(() => {
    if (!token) saveDraft({ title, prize, secs, maxPlayers, startAt, qs });
    setErr(""); // the form changed, so the last complaint may no longer be true
  }, [token, title, prize, secs, maxPlayers, startAt, qs]);
  const toFix = qs.filter((q) => problem(q)).length;
  const nq = qs.length;

  function loadSample(name: string) {
    const s = SAMPLES[name];
    if (!s) return;
    const typed = qs.filter((q) => q.text.trim()).length;
    if (typed && !confirm(`Replace your ${typed} question${typed > 1 ? "s" : ""} with the sample?`)) return;
    setTitle(s.title);
    setPrize(Math.min(s.prizeCkb, limits.maxPrizeCkb));
    setSecs(s.questionSecs);
    setQs(toDraft(s.questions).slice(0, limits.maxQuestions));
    setJson(null);
    setJsonErr("");
  }

  function editJson(v: string) {
    setJson(v);
    try {
      const raw = JSON.parse(v);
      if (!Array.isArray(raw) || raw.length === 0) throw new Error("it needs to be a list of questions");
      setQs(toDraft(raw));
      setJsonErr("");
    } catch (e) {
      setJsonErr(`Can't read that yet: ${(e as Error).message}`);
    }
  }

  async function create() {
    if (!title.trim()) return setErr("Give your show a title");
    if (jsonErr) return setErr("Fix the JSON box, or load a sample");
    const at = qs.findIndex((q) => problem(q));
    if (at >= 0) return setErr(`Question ${at + 1}: ${problem(qs[at])!.toLowerCase()}`);
    setBusy(true);
    try {
      const startsAt = fromLocalInput(startAt);
      const body = { title, questions: fromDraft(qs), prizeCkb: prize, questionSecs: secs, maxPlayers, ...(startsAt != null ? { startsAt } : {}) };
      const r = await postJson<StateMsg & { hostKey?: string }>(token ? "/api/host/shows" : "/api/rooms", body, token);
      if (!token) clearDraft();
      onCreated(r.show.id, r.show.title, r.hostKey);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <>
      <SubBar title="New show" chip={<span className="hc-chip">Draft</span>} step="setup" />
      <div className="hc-split">
        <main className="hc-main">
          <h2 className="hc-h serif">Set up the show</h2>
          <Field label="Show title">
            <input className="hc-input" name="title" placeholder="Friday night quiz" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <div className="hc-grid">
            <Field label="Sample set" hint="Fills the title, prize, timer and questions">
              <select className="hc-input hc-select" onChange={(e) => loadSample(e.target.value)} defaultValue="">
                <option value="" disabled>
                  Load a sample…
                </option>
                {Object.keys(SAMPLES).map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
            </Field>
            <Field label="Prize per right answer" hint="Everyone who gets it right is paid this">
              <span className="hc-suffix">
                <NumInput value={prize} onValue={setPrize} min={1} max={limits.maxPrizeCkb} decimals />
                <span aria-hidden>CKB</span>
              </span>
            </Field>
            <Field label="Seconds per question">
              <NumInput value={secs} onValue={setSecs} min={5} max={60} />
            </Field>
            <Field label="Player cap" hint={token ? undefined : `Up to ${limits.maxPlayers} on testnet`}>
              <NumInput value={maxPlayers} onValue={setMax} min={1} max={limits.maxPlayers} />
            </Field>
            <Field label="Scheduled start (optional, your local time)" hint={SCHEDULE_NOTE} className="hc-span">
              <input className="hc-input" type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
            </Field>
          </div>

          <div className="hc-qhead">
            <h3 className="hc-h3">Questions</h3>
            <span className="hc-mute">{toFix ? `${nq - toFix} ready · ${toFix} to finish` : `${nq} ready`}</span>
          </div>
          <QuestionEditor
            value={qs}
            max={limits.maxQuestions}
            onChange={(v) => {
              setQs(v);
              setJson(null);
              setJsonErr("");
            }}
          />
          <details className="hc-adv">
            <summary>Paste questions as JSON</summary>
            <label className="hc-field">
              <span className="hc-label">A list of: text, choices (2 to 4), answer (0 is the first choice)</span>
              <textarea className="hc-input hc-code" rows={10} value={json ?? JSON.stringify(fromDraft(qs), null, 1)} onChange={(e) => editJson(e.target.value)} spellCheck={false} />
            </label>
            {jsonErr && (
              <p className="hc-err" role="alert">
                {jsonErr}
              </p>
            )}
          </details>
        </main>

        <aside className="hc-side">
          <div className="hc-k">Most the show can pay out</div>
          <div className="hc-sum">
            <span>{nq} {nq === 1 ? "question" : "questions"}</span>
            <span className="hc-mute">×</span>
            <span>{ckb(Math.round(prize * 1e8))} CKB</span>
            <span className="hc-mute">×</span>
            <span>{maxPlayers} players</span>
          </div>
          <div className="hc-big serif tnum gold">
            {ckb(Math.round(nq * prize * maxPlayers * 1e8))}
            <span>CKB</span>
          </div>
          <p className="hc-p">If every player gets every question right. Each right answer pays {ckb(Math.round(prize * 1e8))} CKB about a second after the reveal. {token ? "" : "Prizes are testnet CKB with no cash value, and we fund them."}</p>
          <div className="hc-rule" />
          <div className="hc-k">The answer key</div>
          <p className="hc-p">
            Creating the show publishes a fingerprint of your answers, sealed so nobody can read them. When the show ends the answers are revealed, and anyone can check on the proof page that they weren't changed.
          </p>
          <div className="hc-side-foot">
            <button className="c-btn hc-wide" onClick={create} disabled={busy || !limits.enabled}>
              {busy ? "Creating your show…" : "Create show"}
            </button>
            {!limits.enabled && <p className="hc-p">Opening new rooms is switched off right now.</p>}
            {err && (
              <p className="hc-err" role="alert">
                {err}
              </p>
            )}
          </div>
        </aside>
      </div>
    </>
  );
}

// ---------------------------------------------------------------- control (ready check, live, wrap)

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
  /** Players (not bots) who answered in an earlier show: browser wallets, not people. */
  returning?: number;
}

interface FeedItem {
  q: number;
  pubkey: string;
  status: string;
  latencyMs: number | null;
  reason: string | null;
}

function Control({ id, token, hostUrl }: { id: string; token: string; hostUrl?: string }) {
  const [st, setSt] = useState<StateMsg | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useRef<Live | null>(null);
  const [gone, setGone] = useState("");
  const clock = useServerClock(st?.serverTime);
  const [, tick] = useState(0);
  const counting = st?.show.phase === "question" && !!st.show.deadline;

  useEffect(() => {
    const l = new Live();
    live.current = l;
    l.on((m: Msg) => {
      if (m.t === "state") setSt(m as StateMsg);
      if (m.t === "error" && m.ref === "watch") setGone(String(m.error));
      if (m.t === "payout" && (m.status === "success" || m.status === "abandoned" || m.status === "unknown"))
        setFeed((f) => [{ q: m.q, pubkey: m.pubkey, status: m.status, latencyMs: m.latencyMs ?? null, reason: m.reason ?? null }, ...f].slice(0, 40));
    });
    l.greet({ t: "watch", showId: id });
    const poll = setInterval(() => getJson<Stats>(`/api/host/shows/${id}/stats`, token).then(setStats).catch(() => {}), 3000);
    getJson<Stats>(`/api/host/shows/${id}/stats`, token).then(setStats).catch(() => {});
    return () => {
      l.close();
      clearInterval(poll);
    };
  }, [id, token]);

  // Redraw the countdown while a question is open, or while a scheduled start counts down.
  const scheduled = st?.show.status === "lobby" && st.show.startsAt != null;
  useEffect(() => {
    if (!counting && !scheduled) return;
    const t = setInterval(() => tick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, [counting, scheduled]);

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

  if (!st && gone)
    return (
      <div className="hc-loading" role="alert">
        <p>This show can't be opened ({gone}). It may have been removed.</p>
        <a className="c-btn" href="/host">
          Create a new show
        </a>
      </div>
    );
  if (!st)
    return (
      <p className="hc-loading" role="status">
        Loading…
      </p>
    );
  const s = st.show;
  const joinUrl = `${location.origin}/s/${s.id}`;
  const proofUrl = `${location.origin}/proof/${s.id}`;
  const lastQ = s.currentQ + 1 >= s.total;
  const step: Step = s.status === "lobby" ? "ready" : s.status === "running" ? "live" : "wrap";
  const chip =
    s.status === "lobby" ? (
      <span className="hc-chip gold">● Lobby open</span>
    ) : s.status === "running" ? (
      <span className="hc-chip gold">
        ● Live{s.currentQ >= 0 ? ` · Q${s.currentQ + 1} of ${s.total}` : ""}
      </span>
    ) : (
      <span className="hc-chip ok">
        <CheckIcon size={11} /> {s.status === "settled" ? "Settled" : "Show ended"}
      </span>
    );

  const controls = (
    <>
      <div className="hc-actions">
        {s.status === "lobby" && (
          <button className="c-btn hc-primary" disabled={busy} onClick={() => act("start")}>
            Start show
          </button>
        )}
        {s.status === "running" && (s.phase === "question" || s.phase === "locked") && (
          <button className="c-btn hc-primary" disabled={busy} onClick={() => act("reveal")}>
            Reveal Q{s.currentQ + 1} and pay winners
          </button>
        )}
        {s.status === "running" && s.phase === "reveal" && (
          <button className="c-btn hc-primary" disabled={busy} onClick={() => act("next")}>
            {lastQ ? "Finish show" : `Next: Q${s.currentQ + 2}`}
          </button>
        )}
        {(s.status === "running" || s.status === "lobby") && (
          <button className="c-btn ghost hc-end" disabled={busy} onClick={() => act("end")}>
            End now
          </button>
        )}
      </div>
      {err && (
        <p className="hc-err" role="alert">
          {err}
        </p>
      )}
    </>
  );

  const links = (
    <nav className="hc-links" aria-label="Show pages">
      <a href={joinUrl} target="_blank" rel="noreferrer">
        Player link
      </a>
      <a href={`/screen/${s.id}`} target="_blank" rel="noreferrer">
        Big screen
      </a>
      <a href={`/proof/${s.id}`} target="_blank" rel="noreferrer">
        Proof page
      </a>
    </nav>
  );

  return (
    <>
      <SubBar title={s.title} chip={chip} tag={s.phase} step={step} />
      {!s.hubOk && (
        <div className="hc-banner" role="alert">
          <WarnIcon size={18} />
          <b>Hub unreachable</b>
          <span>The payment hub isn't answering.</span>
        </div>
      )}
      <div className="hc-split">
        <main className="hc-main">
          {s.status === "lobby" && <ReadyCheck s={s} now={clock()} />}
          {s.status === "lobby" && <Schedule s={s} token={token} onSaved={setSt} />}
          {s.status === "running" && <LiveQuestion st={st} left={counting && s.deadline ? s.deadline - clock() : null} />}
          {(s.status === "ended" || s.status === "settled") && <Wrap s={s} stats={stats} again={!!hostUrl} />}

          {controls}
          {s.status === "running" && <Progress s={s} />}

          {s.status === "lobby" && (
            <p className="hc-p hc-mute">
              {ckb(s.prize)} CKB per right answer · {s.questionSecs}s per question · up to {s.maxPlayers} players
            </p>
          )}
          {stats && <Metrics stats={stats} />}
        </main>

        <aside className="hc-side">
          {s.status === "lobby" && (
            <>
              <div className="hc-k">In the lobby</div>
              <div className="hc-duo">
                <div>
                  <div className="hc-big serif tnum">{s.players}</div>
                  <div className="hc-mute hc-small">joined</div>
                </div>
                <div>
                  <div className="hc-big serif tnum gold">{s.ready}</div>
                  <div className="hc-mute hc-small">ready to win</div>
                </div>
              </div>
              {s.players > s.ready && <p className="hc-p">{s.players - s.ready} still getting ready.</p>}
              <div className="hc-rule" />
              <div className="hc-invite">
                <div className="hc-k">Invite players</div>
                <div className="hc-url" data-host="join-url">{joinUrl}</div>
                <p className="hc-small hc-mute">Ask them to open it a few minutes before you start: the first time, setting up a player's wallet takes one to three minutes.</p>
                <p className="hc-small hc-mute">Trying it on one computer? Open the player link in a separate window, side by side with this one. A player tab left in the background gets its prize only when you switch back to it.</p>
                <div className="hc-actions">
                  <CopyButton text={joinUrl} label="Copy player link" />
                </div>
              </div>
              {links}
            </>
          )}
          {(s.status === "ended" || s.status === "settled") && (
            <>
              <div className="hc-k">Share the receipts</div>
              <div className="hc-paper">
                <div className="hc-paper-k">Proof page, public</div>
                <div className="hc-paper-url">{proofUrl.replace(/^https?:\/\//, "")}</div>
                <div className="hc-paper-k">Answer key, commitment and every payment.</div>
              </div>
              <div className="hc-actions">
                <CopyButton text={proofUrl} />
                <a className="c-btn ghost sm" href={`/proof/${s.id}`} target="_blank" rel="noreferrer">
                  Open
                </a>
              </div>
              <div className="hc-rule" />
              {links}
            </>
          )}
          {s.status === "running" && links}
          {hostUrl && (s.status === "lobby" || s.status === "running") && (
            <div className="hc-invite">
              <div className="hc-k">Your private host link</div>
              <p className="hc-small hc-mute">Opens these controls on another device. Anyone with it can run this show, so don't share it with players.</p>
              <div className="hc-actions">
                <CopyButton text={hostUrl} label="Copy host link" quiet />
              </div>
            </div>
          )}
          <Reports showId={s.id} token={token} />
          <Payouts stats={stats} feed={feed} />
        </aside>
      </div>
    </>
  );
}

function ReadyCheck({ s, now }: { s: ShowState; now: number }) {
  const e = s.escrow;
  const held = e ? e.held + e.settled : 0;
  const left = untilStart(s.startsAt, now);
  return (
    <>
      <h2 className="hc-h serif">Ready check</h2>
      <div className="hc-checks">
        <Check ok title={`${s.total} ${s.total === 1 ? "question" : "questions"}, answers sealed`} aside={<span className="mono">{short(s.commitment, 4)}</span>}>
          <span className="mono hc-break">fingerprint {s.commitment}</span>
        </Check>
        {e?.tranches > 0 ? (
          <Check ok={e.locked} warn title={e.locked ? `Prize pool locked · ${ckb(held)} CKB` : held > 0 ? `Prize pool locking · ${ckb(held)} / ${ckb(e.total)} CKB` : "Prize pool not funded yet"}>
            Prize pool: {ckb(e.total)} CKB in {e.tranches} parts, one per question · locked {ckb(e.held)} ({e.heldCount}/{e.tranches}) · paid out {ckb(e.settled)} · returned {ckb(e.refunded)}. When the show
            ends, the parts for questions that paid someone go to the prizes and the rest go back to the sponsor. Each part covers up to{" "}
            {Math.floor(e.total / e.tranches / s.prize)} winners; prizes beyond that are paid from the show's own payment server.
          </Check>
        ) : (
          <Check ok={false} warn title="No prize pool locked">
            No hold invoices for this show.
          </Check>
        )}
        <Check ok={s.hubOk} title={s.hubOk ? "Payment server online" : "Payment server offline"} />
        {s.startsAt != null && (
          <Check ok={left != null} warn title={left != null ? `Starts in ${fmtCountdown(left)}` : "Scheduled start has passed: start when you're ready"} aside={<span>{localTime(s.startsAt)}</span>}>
            {SCHEDULE_NOTE}
          </Check>
        )}
      </div>
    </>
  );
}

/** Set, change or clear the scheduled start while the lobby is open. */
function Schedule({ s, token, onSaved }: { s: ShowState; token: string; onSaved: (st: StateMsg) => void }) {
  const [v, setV] = useState(() => (s.startsAt != null ? toLocalInput(s.startsAt) : ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function save(startsAt: number | null) {
    setBusy(true);
    try {
      onSaved(await postJson<StateMsg>(`/api/host/shows/${s.id}/schedule`, { startsAt }, token));
      setErr("");
      if (startsAt == null) setV("");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="hc-sched"
      onSubmit={(e) => {
        e.preventDefault();
        save(fromLocalInput(v));
      }}
    >
      <Field label="Scheduled start (your local time)" hint={SCHEDULE_NOTE}>
        <input className="hc-input" type="datetime-local" value={v} onChange={(e) => setV(e.target.value)} />
      </Field>
      <div className="hc-actions">
        <button className="c-btn sm" disabled={busy || !v}>
          {s.startsAt != null ? "Update start time" : "Set start time"}
        </button>
        {s.startsAt != null && (
          <button type="button" className="c-btn ghost sm" disabled={busy} onClick={() => save(null)}>
            Clear
          </button>
        )}
      </div>
      {err && (
        <p className="hc-err" role="alert">
          {err}
        </p>
      )}
    </form>
  );
}

function LiveQuestion({ st, left }: { st: StateMsg; left: number | null }) {
  const s = st.show;
  const q = st.question;
  const r = st.reveal;
  if (!q)
    return (
      <div className="hc-qcard">
        <p className="hc-p">Waiting for the next question.</p>
      </div>
    );
  const secs = left != null ? Math.max(0, Math.ceil(left / 1000)) : 0;
  const frac = left != null && s.questionSecs > 0 ? Math.max(0, Math.min(1, left / 1000 / s.questionSecs)) : 0;
  const total = r ? r.counts.reduce((a, b) => a + b, 0) : 0;
  const max = r ? Math.max(1, ...r.counts) : 1;
  return (
    <section className="hc-qcard" aria-label={`Question ${q.q + 1}`}>
      <div className="hc-qtop">
        <b>
          Question {q.q + 1} of {s.total}
        </b>
        {r && <span className="hc-mute">Answer: {q.choices[r.answer]}</span>}
        <span className="hc-qtimer">
          {s.phase === "question" && left != null ? (
            <>
              <span className="hc-ring" style={{ "--p": `${frac * 100}%` } as React.CSSProperties}>
                <span className="tnum">{secs}</span>
              </span>
              seconds left
            </>
          ) : s.phase === "locked" ? (
            "Answers locked"
          ) : s.phase === "reveal" ? (
            "Revealed"
          ) : null}
        </span>
      </div>
      <h2 className="hc-qtext serif">{q.text}</h2>
      <div className="hc-meter">
        <span className="hc-track">
          <span style={{ width: `${s.players ? Math.min(100, (100 * s.answered) / s.players) : 0}%` }} />
        </span>
        <span className="hc-small tnum">
          <b>
            {s.answered} of {s.players}
          </b>{" "}
          answered
        </span>
      </div>
      <div className="hc-split-bars">
        {q.choices.map((c, i) => {
          const right = r?.answer === i;
          return (
            <div key={i} className={`hc-sb${right ? " right" : ""}`}>
              <Shape i={i} size={13} />
              <span className="hc-ell">
                {c}
                {right && " ✓"}
              </span>
              <span className="hc-track">{r && <span style={{ width: `${(100 * r.counts[i]) / max}%` }} />}</span>
              <span className="tnum hc-sb-n" title={r ? `${r.counts[i]} answers` : undefined}>
                {r ? `${total ? Math.round((100 * r.counts[i]) / total) : 0}%` : ""}
              </span>
            </div>
          );
        })}
      </div>
      {r && <p className="hc-small hc-mute">Split {r.counts.join(" / ")}</p>}
    </section>
  );
}

function Progress({ s }: { s: ShowState }) {
  return (
    <div className="hc-prog" role="group" aria-label={`Question ${s.currentQ + 1} of ${s.total}`}>
      {Array.from({ length: s.total }, (_, i) => {
        const done = i < s.currentQ || (i === s.currentQ && s.phase === "reveal");
        const now = i === s.currentQ && !done;
        return (
          <span key={i} className={done ? "done" : now ? "now" : ""} aria-hidden>
            {done ? <CheckIcon size={12} /> : i + 1}
          </span>
        );
      })}
    </div>
  );
}

/**
 * "Run it again": a weekly host shouldn't retype the questions. Fills the New show form from this
 * show (the answers are public once a show ends, via its proof data) and opens it.
 */
async function runAgain(s: ShowState) {
  const p = await getJson<{ show: { questions: { text: string; choices: string[]; answer: number }[] | null } }>(`/api/shows/${s.id}/proof`);
  const qs = (p.show.questions ?? []).map((q) => ({ text: q.text, choices: [0, 1, 2, 3].map((i) => q.choices[i] ?? ""), answer: q.answer }));
  if (!qs.length) throw new Error("This show's questions aren't public yet");
  saveDraft({ title: s.title, prize: s.prize / 1e8, secs: s.questionSecs, maxPlayers: s.maxPlayers, startAt: "", qs });
  location.assign("/host");
}

function Wrap({ s, stats, again }: { s: ShowState; stats: Stats | null; again?: boolean }) {
  const [againErr, setAgainErr] = useState("");
  const paid = stats?.payouts.byStatus.success ?? 0;
  const notPaid = stats ? stats.payouts.total - paid : 0;
  const e = s.escrow;
  return (
    <>
      <h2 className="hc-h hc-h-xl serif">
        That's the show. <i>Nicely run.</i>
      </h2>
      {stats && (
        <div className="hc-tiles">
          <div>
            <div className="hc-tile-v gold tnum">{ckb(paid * s.prize)}</div>
            <div className="hc-tile-k">CKB paid to players</div>
          </div>
          <div>
            <div className="hc-tile-v tnum">{paid}</div>
            <div className="hc-tile-k">payouts confirmed</div>
          </div>
          <div>
            <div className="hc-tile-v tnum">{s.players}</div>
            <div className="hc-tile-k">players</div>
          </div>
          <div>
            <div className="hc-tile-v tnum">{ms(stats.payouts.latencyMs.p50)}</div>
            <div className="hc-tile-k">median payout</div>
          </div>
        </div>
      )}
      <div className="hc-checks">
        <Check ok title="Answer key revealed" aside={<span className="mono">{short(s.commitment, 4)}</span>}>
          The proof page checks them against the fingerprint published when the show was created.
        </Check>
        {stats && (
          <Check ok={notPaid === 0} warn title={notPaid === 0 ? "Every payout confirmed" : `${notPaid} of ${stats.payouts.total} payouts not confirmed`}>
            {Object.entries(stats.payouts.byStatus)
              .map(([k, v]) => `${k} ${v}`)
              .join(" · ") || "No payouts"}
          </Check>
        )}
        {e?.tranches > 0 && (
          <Check ok={e.held === 0} warn title={`Escrow: ${ckb(e.settled)} CKB settled · ${ckb(e.refunded)} CKB refunded`}>
            {ckb(e.total)} CKB in {e.tranches} parts · locked {ckb(e.held)} ({e.heldCount}/{e.tranches}). Ending the show pays out the parts for questions that paid someone and returns the rest.
          </Check>
        )}
      </div>
      {again && (
        <div className="hc-actions">
          <button className="c-btn" onClick={() => runAgain(s).catch((e) => setAgainErr((e as Error).message))}>
            Run it again
          </button>
          <p className="hc-small hc-mute">
            Opens a new show with the same questions and settings, for next week. This show's answers are now public on its proof page, so change a few if your players have seen them.
          </p>
          {againErr && <p className="hc-small" role="alert">{againErr}</p>}
        </div>
      )}
    </>
  );
}

function Metrics({ stats }: { stats: Stats }) {
  return (
    <section className="hc-card" aria-label="Live metrics">
      <h3 className="hc-h3">Live metrics</h3>
      <div className="hc-stats">
        <Stat k="Joined" v={stats.joins} />
        <Stat k="Reached Ready" v={`${stats.reachedReady} (${pct(stats.readyShare)})`} />
        <Stat k="Setup time, typical / slowest 5%" v={`${ms(stats.timeToReadyMs.p50)} / ${ms(stats.timeToReadyMs.p95)}`} />
        <Stat k="Payouts" v={`${stats.payouts.byStatus.success ?? 0}/${stats.payouts.total} (${pct(stats.payouts.successRate)})`} />
        <Stat k="Payout time, typical / slowest 5%" v={`${ms(stats.payouts.latencyMs.p50)} / ${ms(stats.payouts.latencyMs.p95)}`} />
        <Stat k="Payouts retried / sent without receipt" v={`${stats.payouts.retried} / ${stats.payouts.keysend}`} />
        <Stat k="Cashed out" v={stats.cashedOut} />
        <Stat k="Came back from an earlier show" v={stats.returning ?? 0} />
      </div>
      <p className="hc-small hc-mute">
        Stages: {Object.entries(stats.stages).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"} · Devices:{" "}
        {Object.entries(stats.devices).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"} · Payout states:{" "}
        {Object.entries(stats.payouts.byStatus).map(([k, v]) => `${k} ${v}`).join(" · ") || "–"}
      </p>
    </section>
  );
}

function Payouts({ stats, feed }: { stats: Stats | null; feed: FeedItem[] }) {
  return (
    <section className="hc-pay" aria-label="Payout feed">
      {stats && (
        <div className="hc-pay-stats">
          <div>
            <div className="hc-pay-v gold tnum">{ms(stats.payouts.latencyMs.p50)}</div>
            <div className="hc-pay-k">median payout</div>
          </div>
          <div>
            <div className="hc-pay-v tnum">{ms(stats.payouts.latencyMs.p95)}</div>
            <div className="hc-pay-k">slowest 5%</div>
          </div>
          <div>
            <div className="hc-pay-v tnum">
              {stats.payouts.byStatus.success ?? 0}/{stats.payouts.total}
            </div>
            <div className="hc-pay-k">paid</div>
          </div>
        </div>
      )}
      <h3 className="hc-pay-h">Payout feed</h3>
      <ul className="hc-feed">
        {feed.length ? (
          feed.map((f, i) => (
            <li key={i}>
              <span className="hc-feed-coin" style={{ background: coinColour(f.pubkey) }} aria-hidden />
              <span className="mono hc-ell">{short(f.pubkey, 4)}</span>
              <span className="hc-mute">Q{f.q + 1}</span>
              <span className="mono tnum hc-feed-ms">{f.latencyMs ? ms(f.latencyMs) : "—"}</span>
              <span className={`hc-st ${f.status === "success" ? "ok" : "bad"}`}>
                {f.status === "success" ? <CheckIcon size={12} colour="currentColor" /> : <WarnIcon size={13} colour="currentColor" />}
                {f.status === "success" ? "Paid" : f.status}
              </span>
              {f.reason && <span className="hc-feed-why">{f.reason}</span>}
            </li>
          ))
        ) : (
          <li className="hc-mute">Nothing yet.</li>
        )}
      </ul>
    </section>
  );
}

function CopyButton({ text, label = "Copy link", quiet = false }: { text: string; label?: string; quiet?: boolean }) {
  const [done, setDone] = useState<"" | "ok" | "fail">("");
  return (
    <button
      className={`c-btn sm${quiet ? " ghost" : ""}`}
      onClick={() =>
        navigator.clipboard
          ?.writeText(text)
          .then(() => setDone("ok"))
          .catch(() => setDone("fail")) ?? setDone("fail")
      }
    >
      <span aria-live="polite">{done === "ok" ? "Copied" : done === "fail" ? "Copy failed" : label}</span>
    </button>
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
  el.setAttribute("role", "alert");
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function Stat({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="hc-stat">
      <div className="hc-stat-v">{v}</div>
      <div className="hc-stat-k">{k}</div>
    </div>
  );
}
