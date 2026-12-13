import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson, type AppConfig, type StateMsg } from "../lib/api";
import { RESERVE_CKB, startPlayerNode } from "../lib/fiberNode";
import { ckb, ms, short, txUrl } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { abandonStaleOpens, cashOut, keepHubLink, hubChannel, makeInvoice, type ChannelView, type Wallet } from "./node";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";

type Stage = "new" | "grant_queued" | "granting" | "open_queued" | "opening" | "ready" | "failed";
interface PayoutMsg {
  payoutId: number;
  q: number;
  amount: number;
  status: string;
  latencyMs: number | null;
  attempts: number;
  reason: string | null;
}

const buzz = (pattern: number | number[]) => navigator.vibrate?.(pattern);

export function PlayerApp({ showId }: { showId: string }) {
  const [name, setName] = useState(() => localStorage.getItem("gbam-name") ?? "");
  const [joined, setJoined] = useState(false);
  const [tabBusy, setTabBusy] = useState(false);
  const [boot, setBoot] = useState<"idle" | "booting" | "up" | "error">("idle");
  const [bootError, setBootError] = useState("");
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [state, setState] = useState<StateMsg | null>(null);
  const [stage, setStage] = useState<{ stage: Stage; detail: string | null; grantTx: string | null; channelId: string | null }>({ stage: "new", detail: null, grantTx: null, channelId: null });
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [pending, setPending] = useState<number | null>(null);
  const [payouts, setPayouts] = useState<Record<number, PayoutMsg>>({});
  const [channel, setChannel] = useState<ChannelView | null>(null);
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(false);
  const [cash, setCash] = useState<"idle" | "closing" | "closed" | "kept">("idle");
  const [flash, setFlash] = useState<PayoutMsg | null>(null);
  const live = useRef<Live | null>(null);
  const wallet = useRef<Wallet | null>(null);
  const preInvoice = useRef<{ q: number; invoice: string } | null>(null);
  const clock = useServerClock(state?.serverTime);

  // One wallet per browser: a second tab would open the same IndexedDB node twice.
  useEffect(() => {
    if (!("locks" in navigator)) return;
    let release: () => void = () => {};
    navigator.locks.request("gbam-wallet", { ifAvailable: true }, (lock) => {
      if (!lock) {
        setTabBusy(true);
        return;
      }
      return new Promise<void>((r) => (release = r));
    });
    return () => release();
  }, []);

  const refreshChannel = useCallback(async () => {
    if (!wallet.current) return;
    try {
      setChannel(await hubChannel(wallet.current, true));
    } catch {
      /* node busy */
    }
  }, []);

  // Start the node and the live connection once the player joins.
  useEffect(() => {
    if (!joined || tabBusy) return;
    let stop = false;
    let unlink: (() => void) | undefined;
    (async () => {
      setBoot("booting");
      try {
        const c = await getJson<AppConfig>("/api/config");
        setCfg(c);
        const node = await startPlayerNode({ hubAddr: c.hubAddr, ckbRpcUrl: c.ckbRpcUrl, slot: "main", minChannelCkb: BigInt(Math.floor(c.channel / 1e8)) - RESERVE_CKB });
        if (stop) return;
        wallet.current = { node, hubPubkey: c.hubPubkey };
        unlink = keepHubLink(wallet.current, c.hubAddr);
        await abandonStaleOpens(wallet.current).catch(() => 0);
        setBoot("up");
        const l = new Live();
        live.current = l;
        l.onStatus(setConnected);
        l.on(onMessage);
        l.greet({ t: "hello", showId, pubkey: node.pubkey, address: node.address, name });
        refreshChannel();
      } catch (e) {
        setBoot("error");
        setBootError((e as Error).message);
      }
    })();
    return () => {
      stop = true;
      unlink?.();
      live.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined, tabBusy]);

  // Keep the screen awake during the show; a backgrounded tab pauses the node.
  useEffect(() => {
    if (!joined) return;
    let lock: WakeLockSentinel | undefined;
    const get = () => navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    get();
    const vis = () => document.visibilityState === "visible" && get();
    document.addEventListener("visibilitychange", vis);
    return () => {
      document.removeEventListener("visibilitychange", vis);
      lock?.release();
    };
  }, [joined]);

  // Poll the channel balance from the player's own node.
  useEffect(() => {
    if (boot !== "up") return;
    const id = setInterval(refreshChannel, 4000);
    return () => clearInterval(id);
  }, [boot, refreshChannel]);

  const onMessage = useCallback((m: Msg) => {
    switch (m.t) {
      case "state":
        setState(m as StateMsg);
        break;
      case "channel_status":
        setStage({ stage: m.stage, detail: m.detail, grantTx: m.grantTx, channelId: m.channelId });
        if (m.stage === "ready") refreshChannel();
        break;
      case "grant_sent":
        setStage((s) => ({ ...s, grantTx: m.txHash }));
        break;
      case "question":
        setPending(null);
        setFlash(null); // never let the payout overlay cover a new question's buttons
        prepareInvoice(m.q, m.prize);
        buzz(30);
        break;
      case "my_answers":
        setAnswers(Object.fromEntries((m.answers as { q: number; choice: number }[]).map((a) => [a.q, a.choice])));
        break;
      case "answer_ok":
        setAnswers((a) => ({ ...a, [m.q]: m.choice }));
        setPending(null);
        break;
      case "payout":
        setPayouts((p) => ({ ...p, [m.q]: m as unknown as PayoutMsg }));
        if (m.status === "success") {
          setFlash(m as unknown as PayoutMsg);
          buzz([60, 40, 120]);
          refreshChannel();
          setTimeout(() => setFlash(null), 3500);
        }
        break;
      case "request_invoice":
        answerInvoiceRequest(m);
        break;
      case "error":
        setPending(null);
        if (m.ref === "answer" || m.ref === "hello") setNotice(m.error);
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function prepareInvoice(q: number, prize: number) {
    const w = wallet.current;
    if (!w) return;
    try {
      preInvoice.current = { q, invoice: await makeInvoice(w, prize, `Gbam! ${showId} Q${q + 1}`) };
    } catch {
      preInvoice.current = null;
    }
  }

  async function answerInvoiceRequest(m: Msg) {
    const w = wallet.current;
    if (!w) return;
    try {
      const invoice = await makeInvoice(w, m.amount, `Gbam! ${showId} Q${m.q + 1} retry`);
      live.current?.send({ t: "invoice_for", payoutId: m.payoutId, invoice });
    } catch {
      /* the server falls back to keysend */
    }
  }

  async function choose(q: number, choice: number) {
    if (pending != null || answers[q] != null) return;
    setPending(choice);
    setNotice("");
    buzz(15);
    let invoice = preInvoice.current?.q === q ? preInvoice.current.invoice : undefined;
    preInvoice.current = null;
    if (!invoice && wallet.current && state) {
      try {
        invoice = await makeInvoice(wallet.current, state.show.prize, `Gbam! ${showId} Q${q + 1}`);
      } catch {
        /* answer anyway; the server asks for an invoice when it pays */
      }
    }
    live.current?.send({ t: "answer", q, choice, invoice });
  }

  async function doCashOut() {
    if (!wallet.current || !channel) return;
    setCash("closing");
    live.current?.send({ t: "cashout_started", channelId: channel.channelId });
    try {
      await cashOut(wallet.current, channel.channelId);
      for (let i = 0; i < 120; i++) {
        const c = await hubChannel(wallet.current, true);
        setChannel(c);
        if (c?.closeTx) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
      setCash("closed");
    } catch (e) {
      setNotice(`Cash-out failed: ${(e as Error).message}`);
      setCash("idle");
    }
  }

  const won = useMemo(() => Object.values(payouts).filter((p) => p.status === "success").reduce((s, p) => s + p.amount, 0), [payouts]);
  const correct = useMemo(() => Object.values(payouts).length, [payouts]);

  // Before joining: the show's public state, for the prize-pool badge on the join card.
  const [preview, setPreview] = useState<StateMsg | null>(null);
  useEffect(() => {
    if (!joined) getJson<StateMsg>(`/api/shows/${showId}`).then(setPreview).catch(() => {});
  }, [joined, showId]);

  // ------------------------------------------------------------------ render

  if (tabBusy) return <Shell><div className="card center"><h2>Gbam! is open in another tab</h2><p>Your wallet can only run in one tab at a time. Close the other tab, then reload this one.</p></div></Shell>;

  if (!joined)
    return (
      <Shell>
        <form
          className="card join"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            localStorage.setItem("gbam-name", name.trim());
            setJoined(true);
          }}
        >
          <h1 className="logo">Gbam!</h1>
          <p className="lede">Live quiz. Every right answer is paid to your phone about a second later.</p>
          {preview?.show.phase === "lobby" && <PoolBadge escrow={preview.show.escrow} />}
          <label>
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="e.g. Ada" autoFocus />
          </label>
          <button className="big" disabled={!name.trim()}>Join show</button>
          <p className="fine">Testnet show: prizes are testnet CKB with no money value. Nothing to install, no sign-up. Your wallet lives in this browser.</p>
        </form>
      </Shell>
    );

  if (boot === "error")
    return (
      <Shell>
        <div className="card center">
          <h2>Your wallet couldn't start</h2>
          <p className="err">{bootError}</p>
          <p className="fine">Gbam! needs a recent Chrome, Edge, Firefox or Safari. Private or in-app browsers may block it. Try opening the link in your main browser.</p>
          <button onClick={() => location.reload()}>Try again</button>
        </div>
      </Shell>
    );

  const show = state?.show;
  const q = state?.question;
  const reveal = state?.reveal;
  const ready = stage.stage === "ready";

  return (
    <Shell connected={connected} balance={ready && channel ? channel.local : undefined}>
      {flash && (
        <div className="flash" onClick={() => setFlash(null)}>
          <div className="flash-amt">+{ckb(flash.amount)} CKB</div>
          <div className="flash-word">Gbam!</div>
          {flash.latencyMs != null && <div className="flash-sub">paid {ms(flash.latencyMs)} after the reveal</div>}
        </div>
      )}

      {notice && <div className="notice" onClick={() => setNotice("")}>{notice}</div>}

      {(!show || show.phase === "lobby") && (
        <div className="card">
          <h2>{show?.title ?? "Connecting…"}</h2>
          {show && (
            <p className="lede">
              {ckb(show.prize)} CKB for every right answer · {show.total} questions · {show.players} in the lobby
            </p>
          )}
          {show && <PoolBadge escrow={show.escrow} />}
          <Stepper boot={boot} stage={stage} cfg={cfg} />
          {ready && <p className="ok-line">You're ready. The host will start soon: keep this tab open.</p>}
          <Explainer />
          {show && (
            <p className="fine mono" title="sha256 of the questions, answers and a secret salt; revealed after the show">
              Answer key locked: {short(show.commitment, 8)}
            </p>
          )}
        </div>
      )}

      {show && q && (show.phase === "question" || show.phase === "locked" || show.phase === "reveal") && (
        <div className="card question">
          <div className="qhead">
            <span>
              Question {q.q + 1}/{show.total}
            </span>
            {show.phase === "question" && show.deadline && <Countdown deadline={show.deadline} now={clock} />}
            {show.phase === "locked" && <span className="pill">Locked</span>}
          </div>
          <h2 className="qtext">{q.text}</h2>
          <div className={`choices n${q.choices.length}`}>
            {q.choices.map((c, i) => {
              const mine = answers[q.q] === i || pending === i;
              const isAns = reveal?.q === q.q && reveal.answer === i;
              const cls = ["choice", `c${i}`, mine ? "mine" : "", reveal ? (isAns ? "right" : mine ? "wrong" : "dim") : "", answers[q.q] != null && !mine && !reveal ? "dim" : ""].join(" ");
              return (
                <button key={i} className={cls} disabled={show.phase !== "question" || answers[q.q] != null || pending != null} onClick={() => choose(q.q, i)}>
                  <span>{c}</span>
                  {reveal && <small>{reveal.counts[i]}</small>}
                </button>
              );
            })}
          </div>
          <ResultLine q={q.q} answers={answers} pending={pending} reveal={reveal ?? null} payout={payouts[q.q]} ready={ready} phase={show.phase} />
          {!ready && <p className="fine">Your prize channel is still opening ({stageLabel(stage.stage)}). Play on: anything you win is paid as soon as it's ready.</p>}
        </div>
      )}

      {show && show.phase === "ended" && (
        <div className="card center">
          <h2>That's the show!</h2>
          <p className="won">
            You won <b>{ckb(won)} CKB</b>
            <span className="fine"> ({correct} right)</span>
          </p>
          {channel && (
            <p className="fine">
              In your prize channel: {ckb(channel.local)} CKB, plus your 100 CKB welcome reserve.
            </p>
          )}
          {cash === "idle" && channel?.state === "ChannelReady" && (
            <div className="row">
              <button className="big" onClick={doCashOut}>Cash out</button>
              <button className="ghost" onClick={() => setCash("kept")}>Keep for next show</button>
            </div>
          )}
          {cash === "closing" && <p>Closing your channel… this takes about a minute.</p>}
          {(cash === "closed" || channel?.closeTx) && channel?.closeTx && (
            <p>
              Cashed out on-chain:{" "}
              <a href={txUrl(channel.closeTx)} target="_blank" rel="noreferrer">
                {short(channel.closeTx)}
              </a>
            </p>
          )}
          {cash === "kept" && <p className="fine">Your channel stays open: next show, you're ready in seconds. Don't clear this site's data, or the wallet is lost.</p>}
          {wallet.current && (
            <p className="fine mono">
              Your address: {short(wallet.current.node.address, 10)}
            </p>
          )}
          <a className="fine" href={`/proof/${showId}`}>Check this show's proof page →</a>
        </div>
      )}
    </Shell>
  );
}

function stageLabel(s: Stage) {
  return { new: "starting", grant_queued: "funding queued", granting: "funding your wallet", open_queued: "waiting to open", opening: "opening", ready: "ready", failed: "failed" }[s];
}

function Stepper({ boot, stage, cfg }: { boot: string; stage: { stage: Stage; detail: string | null; grantTx: string | null }; cfg: AppConfig | null }) {
  const s = stage.stage;
  const order: Stage[] = ["new", "grant_queued", "granting", "open_queued", "opening", "ready"];
  const at = order.indexOf(s);
  const steps = [
    { label: "Starting your wallet", done: boot === "up", active: boot === "booting" },
    {
      label: "Wallet funded",
      sub: cfg ? `a ${ckb(cfg.grant)} CKB welcome grant, yours to keep` : undefined,
      done: at >= 3 || s === "ready",
      active: s === "grant_queued" || s === "granting",
      link: stage.grantTx,
    },
    { label: "Opening your prize channel", sub: s === "opening" ? stage.detail ?? undefined : undefined, done: s === "ready", active: s === "open_queued" || s === "opening" },
    { label: "Ready", done: s === "ready", active: false },
  ];
  return (
    <ol className="stepper">
      {steps.map((st, i) => (
        <li key={i} className={st.done ? "done" : st.active ? "active" : ""}>
          <span className="dot">{st.done ? "✓" : i + 1}</span>
          <span>
            {st.label}
            {st.sub && <small>{st.sub}</small>}
            {st.link && (
              <small>
                <a href={txUrl(st.link)} target="_blank" rel="noreferrer">
                  grant tx {short(st.link, 4)}
                </a>
              </small>
            )}
          </span>
        </li>
      ))}
      {s === "failed" && (
        <li className="failed">
          <span className="dot">!</span>
          <span>
            Couldn't open your channel{stage.detail ? `: ${stage.detail}` : ""}. <button className="link" onClick={() => location.reload()}>Retry</button>
          </span>
        </li>
      )}
    </ol>
  );
}

function Explainer() {
  return (
    <details className="explainer">
      <summary>Why does my wallet take a minute?</summary>
      <p>
        Your wallet is a real Fiber node running in this tab. The first time you join, the host sends it a small on-chain grant and
        then opens a payment channel to it. Both steps wait for CKB blocks, so they take a minute or two.
      </p>
      <p>After that, every prize moves inside the channel: no block to wait for, so it arrives in about a second. Next show, you're ready in seconds.</p>
    </details>
  );
}

function ResultLine(p: { q: number; answers: Record<number, number>; pending: number | null; reveal: StateMsg["reveal"]; payout?: PayoutMsg; ready: boolean; phase: string }) {
  const mine = p.answers[p.q];
  if (p.pending != null) return <p className="result">Locking in…</p>;
  if (p.reveal?.q !== p.q) return <p className="result">{mine != null ? "Locked in. Wait for the reveal…" : p.phase === "question" ? "Tap your answer" : "Time's up"}</p>;
  if (mine == null) return <p className="result">No answer this time.</p>;
  if (mine !== p.reveal.answer) return <p className="result wrong-t">Not this one.</p>;
  const po = p.payout;
  if (!po) return <p className="result right-t">Right! Paying…</p>;
  if (po.status === "success") return <p className="result right-t">+{ckb(po.amount)} CKB · Gbam! {po.latencyMs != null && <small>({ms(po.latencyMs)})</small>}</p>;
  if (po.status === "abandoned" || po.status === "unknown") return <p className="result wrong-t">Payment problem: {po.reason}. It's on the proof page.</p>;
  if (po.status === "waiting") return <p className="result right-t">Right! Paid as soon as your channel is ready.</p>;
  return <p className="result right-t">Right! Paying… {po.attempts > 1 && <small>(try {po.attempts})</small>}</p>;
}

function Countdown({ deadline, now }: { deadline: number; now: () => number }) {
  const [, force] = useState(0);
  useEffect(() => {
    const id = setInterval(() => force((x) => x + 1), 200);
    return () => clearInterval(id);
  }, []);
  const left = Math.max(0, Math.ceil((deadline - now()) / 1000));
  return <span className={`count ${left <= 3 ? "hot" : ""}`}>{left}</span>;
}

function Shell({ children, connected, balance }: { children: React.ReactNode; connected?: boolean; balance?: number }) {
  return (
    <div className="player">
      <header className="bar">
        <span className="logo-sm">Gbam!</span>
        {balance != null && <span className="bal">{ckb(balance)} CKB</span>}
        {connected === false && <span className="pill warn">reconnecting…</span>}
      </header>
      <main>{children}</main>
    </div>
  );
}
