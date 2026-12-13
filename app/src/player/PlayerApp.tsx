import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson, type AppConfig, type StateMsg } from "../lib/api";
import { ckb, ms, short, txUrl } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { abandonStaleOpens, makeInvoice } from "./node";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";
import { CashOut } from "./CashOut";
import { envProblem, IOS_NOTE, isIOS, lsGet, lsSet } from "./env";
import { BusyTab, HubLine, Shell, Unsupported } from "./ui";
import { useWalletLock, useWalletNode } from "./useWallet";

type Stage = "new" | "grant_queued" | "granting" | "open_queued" | "opening" | "ready" | "failed";
interface PayoutMsg {
  payoutId: number;
  showId?: string;
  pubkey?: string; // set on the show-wide copy every watcher of the show receives
  q: number;
  amount: number;
  status: string;
  latencyMs: number | null;
  attempts: number;
  reason: string | null;
  replay?: boolean;
}

const PENDING = new Set(["waiting", "queued", "awaiting_invoice", "inflight"]);
const PROBLEM = new Set(["abandoned", "unknown"]);
/** hello errors after which this browser should stop trying to rejoin the show */
const FATAL_HELLO = /no such show|this show has ended|this show is full/;

const buzz = (pattern: number | number[]) => navigator.vibrate?.(pattern);
const joinedKey = (showId: string) => `gbam-joined:${showId}`;

export function PlayerApp({ showId }: { showId: string }) {
  const problem = useMemo(envProblem, []);
  const [name, setName] = useState(() => lsGet("gbam-name") ?? "");
  // Auto-rejoin: this browser joined this show before (reload, phone slept, tab killed).
  const [joined, setJoined] = useState(() => !!lsGet(joinedKey(showId)) && !!lsGet("gbam-name"));
  const [fatal, setFatal] = useState("");
  const lock = useWalletLock(joined && !problem);
  const w = useWalletNode(joined && !problem && lock === "held" && !fatal);
  const { wallet, walletRef, cfg, channel, refreshChannel, hubPeer } = w;
  const [state, setState] = useState<StateMsg | null>(null);
  const [stage, setStage] = useState<{ stage: Stage; detail: string | null; grantTx: string | null; channelId: string | null }>({ stage: "new", detail: null, grantTx: null, channelId: null });
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [answersKnown, setAnswersKnown] = useState(false); // my_answers received (after a reload)
  const [pending, setPending] = useState<number | null>(null);
  const [payouts, setPayouts] = useState<Record<number, PayoutMsg>>({});
  const [notice, setNotice] = useState("");
  const [connected, setConnected] = useState(true);
  const [flash, setFlash] = useState<PayoutMsg | null>(null);
  const live = useRef<Live | null>(null);
  const preInvoice = useRef<{ q: number; invoice: string } | null>(null);
  const clock = useServerClock(state?.serverTime);

  // Once the node is up: tidy stale opens, then the live connection (hello is re-sent on every reconnect).
  useEffect(() => {
    if (!wallet) return;
    abandonStaleOpens(wallet).catch(() => 0);
    const l = new Live();
    live.current = l;
    l.onStatus(setConnected);
    l.on(onMessage);
    l.greet({ t: "hello", showId, pubkey: wallet.node.pubkey, address: wallet.node.address, name: lsGet("gbam-name") || name });
    // Tell the server when this page is hidden: it holds prizes until the page is back, because a
    // payment the node can't answer within 30 s makes the hub force-close the channel.
    const sendVis = () => l.send({ t: "visibility", visible: document.visibilityState !== "hidden" });
    const offStatus = l.onStatus((up) => up && sendVis());
    document.addEventListener("visibilitychange", sendVis);
    return () => {
      offStatus();
      document.removeEventListener("visibilitychange", sendVis);
      l.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet]);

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

  const onMessage = useCallback((m: Msg) => {
    switch (m.t) {
      case "state":
        setState(m as StateMsg);
        lsSet("gbam-last-show", showId); // for the wallet page's "back to the show" link
        break;
      case "channel_status":
        setStage({ stage: m.stage, detail: m.detail, grantTx: m.grantTx, channelId: m.channelId });
        if (m.stage === "ready") refreshChannel();
        break;
      case "hub_peer":
        hubPeer(!!m.connected);
        break;
      case "hub_ok":
        setState((s) => (s ? { ...s, show: { ...s.show, hubOk: !!m.ok } } : s));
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
        setAnswersKnown(true);
        break;
      case "answer_ok":
        setAnswers((a) => ({ ...a, [m.q]: m.choice }));
        setPending(null);
        break;
      case "payout": {
        const po = m as unknown as PayoutMsg;
        if (po.showId && po.showId !== showId) break; // a late result from another show
        // The show's own feed (for the big screen and host) also reaches players: other players'
        // payouts carry their pubkey. Only ours count here.
        if (po.pubkey && po.pubkey !== walletRef.current?.node.pubkey) break;
        setPayouts((p) => ({ ...p, [po.q]: po }));
        // Replays (sent again on every hello) update the screen but don't celebrate twice.
        if (po.status === "success" && !po.replay) {
          setFlash(po);
          buzz([60, 40, 120]);
          refreshChannel();
          setTimeout(() => setFlash(null), 3500);
        }
        break;
      }
      case "request_invoice":
        answerInvoiceRequest(m);
        break;
      case "error":
        setPending(null);
        if (m.ref === "hello" && FATAL_HELLO.test(m.error)) {
          lsSet(joinedKey(showId), null);
          live.current?.close();
          setFatal(m.error);
        } else if (m.ref === "answer" || m.ref === "hello") setNotice(m.error);
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function prepareInvoice(q: number, prize: number) {
    const wl = walletRef.current;
    if (!wl) return;
    try {
      preInvoice.current = { q, invoice: await makeInvoice(wl, prize, `Clink! ${showId} Q${q + 1}`) };
    } catch {
      preInvoice.current = null;
    }
  }

  async function answerInvoiceRequest(m: Msg) {
    const wl = walletRef.current;
    if (!wl) return;
    try {
      const invoice = await makeInvoice(wl, m.amount, `Clink! ${m.showId ?? showId} Q${m.q + 1} retry`);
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
    if (!invoice && walletRef.current && state) {
      try {
        invoice = await makeInvoice(walletRef.current, state.show.prize, `Clink! ${showId} Q${q + 1}`);
      } catch {
        /* answer anyway; the server asks for an invoice when it pays */
      }
    }
    live.current?.send({ t: "answer", q, choice, invoice });
  }

  /** Onboarding failed: say hello again; the server re-queues the player (onboard() restarts from "failed"). */
  const retryOnboarding = () => {
    const l = live.current;
    if (l?.greeting) l.greet(l.greeting);
    else location.reload();
  };

  const paid = useMemo(() => Object.values(payouts).filter((p) => p.status === "success"), [payouts]);
  const won = paid.reduce((s, p) => s + p.amount, 0);
  const owed = Object.values(payouts).filter((p) => PENDING.has(p.status));
  const troubled = Object.values(payouts).filter((p) => PROBLEM.has(p.status));
  const correct = Object.values(payouts).length;

  // Before joining: the show's public state, for the prize-pool badge on the join card.
  const [preview, setPreview] = useState<StateMsg | null>(null);
  useEffect(() => {
    if (!joined) getJson<StateMsg>(`/api/shows/${showId}`).then(setPreview).catch(() => {});
  }, [joined, showId]);

  // ------------------------------------------------------------------ render

  if (problem) return <Unsupported problem={problem} />;
  if (lock === "busy") return <BusyTab />;

  if (fatal)
    return (
      <Shell>
        <div className="card center">
          <h2>Can't join this show</h2>
          <p className="err">{fatal[0].toUpperCase() + fatal.slice(1)}.</p>
          <p className="fine">
            <a href="/wallet">Your wallet and cash-out →</a>
          </p>
        </div>
      </Shell>
    );

  if (!joined)
    return (
      <Shell>
        <form
          className="card join"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            lsSet("gbam-name", name.trim());
            lsSet(joinedKey(showId), String(Date.now()));
            setJoined(true);
          }}
        >
          <h1 className="logo">Clink!</h1>
          <p className="lede">Live quiz. Every right answer is paid to your phone about a second later.</p>
          {preview?.show.phase === "lobby" && <PoolBadge escrow={preview.show.escrow} />}
          {isIOS() && <p className="warn-t">{IOS_NOTE}</p>}
          <label>
            Display name
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="e.g. Ada" autoFocus />
          </label>
          <button className="big" disabled={!name.trim()}>Join show</button>
          <p className="fine">Testnet show: prizes are testnet CKB with no money value. Nothing to install, no sign-up. Your wallet lives in this browser.</p>
          <p className="fine">
            <a href="/wallet">Your wallet and cash-out →</a>
          </p>
        </form>
      </Shell>
    );

  if (w.boot === "error")
    return (
      <Shell>
        <div className="card center">
          <h2>Your wallet couldn't start</h2>
          <p className="err">{w.bootError}</p>
          <p className="fine">Clink! needs a recent Chrome, Edge or Firefox. Private or in-app browsers may block it. Try opening the link in your main browser.</p>
          <button onClick={() => location.reload()}>Try again</button>
        </div>
      </Shell>
    );

  const show = state?.show;
  const q = state?.question;
  const reveal = state?.reveal;
  const ready = stage.stage === "ready";
  const live_ = show && show.phase !== "ended";

  return (
    <Shell connected={connected} balance={ready && channel ? channel.local : undefined}>
      {flash && (
        <div className="flash" onClick={() => setFlash(null)}>
          <div className="flash-amt">+{ckb(flash.amount)} CKB</div>
          <div className="flash-word">Clink!</div>
          {flash.latencyMs != null && <div className="flash-sub">paid {ms(flash.latencyMs)} after the reveal</div>}
        </div>
      )}

      {notice && <div className="notice" onClick={() => setNotice("")}>{notice}</div>}
      {w.boot === "up" && live_ && <HubLine hubLink={w.hubLink} hubOk={show?.hubOk} />}

      {(!show || show.phase === "lobby") && (
        <div className="card">
          <h2>{show?.title ?? (w.boot === "up" ? "Connecting to the show…" : "Starting your wallet…")}</h2>
          {show && (
            <p className="lede">
              {ckb(show.prize)} CKB for every right answer · {show.total} questions · {show.players} in the lobby
            </p>
          )}
          {show && <PoolBadge escrow={show.escrow} />}
          <Stepper boot={w.boot} stage={stage} cfg={cfg} onRetry={retryOnboarding} />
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
                <button key={i} className={cls} disabled={show.phase !== "question" || answers[q.q] != null || pending != null || w.boot !== "up"} onClick={() => choose(q.q, i)}>
                  <span>{c}</span>
                  {reveal && <small>{reveal.counts[i]}</small>}
                </button>
              );
            })}
          </div>
          <ResultLine known={answersKnown} q={q.q} answers={answers} pending={pending} reveal={reveal ?? null} payout={payouts[q.q]} ready={ready} phase={show.phase} />
          {stage.stage === "failed" ? (
            <p className="fine err">
              Couldn't open your prize channel{stage.detail ? `: ${stage.detail}` : ""}. Your right answers are still recorded.{" "}
              <button className="link" onClick={retryOnboarding}>
                Retry
              </button>
            </p>
          ) : (
            !ready && <p className="fine">Your prize channel is still opening ({stageLabel(stage.stage)}). Play on: anything you win is paid as soon as it's ready.</p>
          )}
        </div>
      )}

      {show && show.phase === "ended" && (
        <div className="card center">
          <h2>That's the show!</h2>
          <p className="won">
            You won <b>{ckb(won)} CKB</b>
            <span className="fine"> ({correct} right)</span>
          </p>
          {owed.length > 0 && (
            <p className="right-t">
              {ckb(owed.reduce((s, p) => s + p.amount, 0))} CKB more is still being paid ({owed.length} prize{owed.length > 1 ? "s" : ""}). Keep this tab open.
            </p>
          )}
          {troubled.length > 0 && (
            <p className="err">
              {troubled.length} prize{troubled.length > 1 ? "s" : ""} ({ckb(troubled.reduce((s, p) => s + p.amount, 0))} CKB) could not be paid: {troubled.map((p) => `Q${p.q + 1} ${p.status}${p.reason ? ` (${p.reason})` : ""}`).join("; ")}. Listed on the proof page.
            </p>
          )}
          {channel && channel.state === "ChannelReady" && <p className="fine">In your prize channel: {ckb(channel.local)} CKB, plus your 100 CKB welcome reserve.</p>}
          <CashOut
            wallet={wallet}
            channel={channel}
            setChannel={w.setChannel}
            hubLink={w.hubLink}
            offerKeep
            onStarted={(channelId) => live.current?.send({ t: "cashout_started", channelId })}
          />
          {wallet && <p className="fine mono">Your address: {short(wallet.node.address, 10)}</p>}
          <p className="fine">
            <a href={`/proof/${showId}`}>Check this show's proof page →</a> · <a href="/wallet">Your wallet →</a>
          </p>
        </div>
      )}
    </Shell>
  );
}

function stageLabel(s: Stage) {
  return { new: "starting", grant_queued: "funding queued", granting: "funding your wallet", open_queued: "waiting to open", opening: "opening", ready: "ready", failed: "failed" }[s];
}

function Stepper({ boot, stage, cfg, onRetry }: { boot: string; stage: { stage: Stage; detail: string | null; grantTx: string | null }; cfg: AppConfig | null; onRetry: () => void }) {
  const s = stage.stage;
  const order: Stage[] = ["new", "grant_queued", "granting", "open_queued", "opening", "ready"];
  const at = order.indexOf(s);
  const steps = [
    { label: "Starting your wallet", done: boot === "up", active: boot === "booting" || boot === "idle" },
    {
      label: "Wallet funded",
      sub: cfg ? `a ${ckb(cfg.grant)} CKB welcome grant, yours to keep` : undefined,
      done: at >= 3 || s === "ready",
      active: s === "grant_queued" || s === "granting",
      link: stage.grantTx,
    },
    { label: "Opening your prize channel", sub: s === "opening" || s === "open_queued" ? stage.detail ?? undefined : undefined, done: s === "ready", active: s === "open_queued" || s === "opening" },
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
            Couldn't open your prize channel{stage.detail ? `: ${stage.detail}` : ""}. Keep this tab open and{" "}
            <button className="link" onClick={onRetry}>
              retry
            </button>
            .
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

function ResultLine(p: { known: boolean; q: number; answers: Record<number, number>; pending: number | null; reveal: StateMsg["reveal"]; payout?: PayoutMsg; ready: boolean; phase: string }) {
  const mine = p.answers[p.q];
  if (!p.known) return <p className="result">…</p>;
  if (p.pending != null) return <p className="result">Locking in…</p>;
  if (p.reveal?.q !== p.q) return <p className="result">{mine != null ? "Locked in. Wait for the reveal…" : p.phase === "question" ? "Tap your answer" : "Time's up"}</p>;
  if (mine == null) return <p className="result">No answer this time.</p>;
  if (mine !== p.reveal.answer) return <p className="result wrong-t">Not this one.</p>;
  const po = p.payout;
  if (!po) return <p className="result right-t">Right! Paying…</p>;
  if (po.status === "success") return <p className="result right-t">+{ckb(po.amount)} CKB · Clink! {po.latencyMs != null && <small>({ms(po.latencyMs)})</small>}</p>;
  if (po.status === "abandoned") return <p className="result err">Right, but the payment failed: {po.reason}. It's on the proof page.</p>;
  if (po.status === "unknown") return <p className="result err">Right, but the payment's outcome is unknown ({po.reason}). It's on the proof page.</p>;
  if (po.status === "waiting")
    return (
      <p className="result right-t">
        {po.attempts > 0
          ? "Right! The first payment try failed; it's retried as soon as your wallet is reachable."
          : p.ready
            ? "Right! Paid as soon as your wallet is reachable (keep this tab open and in front)."
            : "Right! Paid as soon as your channel is ready."}
      </p>
    );
  if (po.status === "inflight" && po.reason)
    return <p className="result right-t">Right! The payment is still in flight ({po.reason}). It's on the proof page.</p>;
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
