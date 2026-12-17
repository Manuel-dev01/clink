import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getJson, withRoster, type AppConfig, type BoardMsg, type MyRankMsg, type Person, type Roster, type StateMsg } from "../lib/api";
import { ckb, ms, short, txUrl } from "../lib/format";
import { Live, type Msg } from "../lib/ws";
import { abandonStaleOpens, makeInvoice } from "./node";
import { useServerClock } from "../lib/clock";
import { PoolBadge } from "../lib/PoolBadge";
import { CashOut } from "./CashOut";
import { envProblem, IOS_NOTE, isIOS, lsGet, lsSet } from "./env";
import { BusyTab, HubLine, Notice, Shell, Unsupported } from "./ui";
import { ArrowIcon, Avatar, CheckIcon, CrossIcon, LockIcon, RetryIcon, Shape, WarnIcon } from "../lib/brand";
import { payoutFx, unlockFx } from "../lib/fx";
import { useWalletLock, useWalletNode } from "./useWallet";
import { fmtCountdown, sayCountdown, untilStart, useTicker } from "../lib/countdown";
import { makeSoloDriver, SOLO_TITLE, soloKey } from "./solo";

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
  // The server refused our hello (e.g. too many new wallets from this network): shown on the setup
  // screen with a Try again, not only as a toast, or the page would just say "Connecting…".
  const [helloErr, setHelloErr] = useState("");
  const [connected, setConnected] = useState(true);
  const [flash, setFlash] = useState<PayoutMsg | null>(null);
  const [me, setMe] = useState<Person | null>(null); // our name and coin key, as the server has them
  const [board, setBoard] = useState<BoardMsg | null>(null);
  const [myRank, setMyRank] = useState<MyRankMsg | null>(null);
  const [cheers, setCheers] = useState<Record<number, "sending" | "sent" | string>>({});
  const [roomCheer, setRoomCheer] = useState<(Person & { id: number }) | null>(null);
  const live = useRef<Live | null>(null);
  const preInvoice = useRef<{ q: number; invoice: string } | null>(null);
  /** The last tap not yet confirmed by the server (resent after a reconnect). */
  const tap = useRef<{ q: number; choice: number; invoice?: string } | null>(null);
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
    // And whether our own node is linked to the hub: prizes wait for that too.
    const offStatus = l.onStatus((up) => {
      if (!up) return;
      sendVis();
      l.send({ t: "hub_link", up: hubUp.current });
    });
    document.addEventListener("visibilitychange", sendVis);
    return () => {
      offStatus();
      document.removeEventListener("visibilitychange", sendVis);
      l.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wallet]);

  const hubUp = useRef(false);
  useEffect(() => {
    hubUp.current = w.hubLink === "up";
    live.current?.send({ t: "hub_link", up: hubUp.current });
  }, [w.hubLink]);
  useEffect(() => {
    if (w.hubStuck) live.current?.send({ t: "hub_link", up: false, stuck: true });
  }, [w.hubStuck]);

  // "Try it alone": this browser opened a 1-seat room, so this page also plays the host (solo.ts).
  const showNow = state?.show;
  const solo = useMemo(() => soloKey(showId, showNow), [showId, showNow?.maxPlayers]); // eslint-disable-line react-hooks/exhaustive-deps
  const driver = useMemo(() => (solo ? makeSoloDriver(showId, solo) : null), [showId, solo]);
  const [, soloTick] = useState(0);
  useEffect(() => {
    if (!driver) return;
    const id = setInterval(() => soloTick((n) => n + 1), 1000); // re-check timers between state messages
    return () => clearInterval(id);
  }, [driver]);
  useEffect(() => {
    if (!driver || !showNow) return;
    const cq = showNow.currentQ;
    const rv = state?.reveal;
    driver(showNow, {
      ready: stage.stage === "ready",
      visible: document.visibilityState !== "hidden",
      linked: w.hubLink === "up",
      answered: answers[cq] != null,
      payout: payouts[cq]?.status,
      wonCurrent: rv && rv.q === cq ? answers[cq] === rv.answer : null,
    });
  });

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
        setHelloErr("");
        setState((prev) => withRoster(m as StateMsg, prev));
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
      case "my_answers": {
        const got = m.answers as { q: number; choice: number }[];
        setAnswers(Object.fromEntries(got.map((a) => [a.q, a.choice])));
        setAnswersKnown(true);
        // A tap made while the connection was down never arrived: send it again now (the server
        // takes one answer per question, and refuses it if the question has closed).
        const t = tap.current;
        if (t && !got.some((a) => a.q === t.q)) live.current?.send({ t: "answer", ...t });
        else tap.current = null;
        if (!t || got.some((a) => a.q === t.q)) setPending(null);
        break;
      }
      case "answer_ok":
        setAnswers((a) => ({ ...a, [m.q]: m.choice }));
        setPending(null);
        tap.current = null;
        break;
      case "payout": {
        const po = m as unknown as PayoutMsg;
        if (po.showId && po.showId !== showId) break; // a late result from another show
        // The show's own feed (for the big screen and host) also reaches players, with a pubkey on
        // each payout, ours included. Ours also comes directly, without one: count only that copy,
        // or every prize would clink twice.
        if (po.pubkey) break;
        setPayouts((p) => ({ ...p, [po.q]: po }));
        // Replays (sent again on every hello) update the screen but don't celebrate twice.
        if (po.status === "success" && !po.replay) {
          setFlash(po);
          payoutFx();
          refreshChannel();
          setTimeout(() => setFlash(null), 3500);
        }
        break;
      }
      case "request_invoice":
        answerInvoiceRequest(m);
        break;
      case "me":
        setMe({ name: m.name, k: m.k });
        break;
      case "leaderboard":
        if (m.showId === showId) setBoard(m as BoardMsg);
        break;
      case "my_rank":
        if (m.showId === showId) setMyRank(m as MyRankMsg);
        break;
      case "cheer_ok":
        setCheers((c) => ({ ...c, [m.q]: "sent" }));
        break;
      case "cheer": {
        // Someone raised a glass (maybe us: our own shows as "Cheers sent" on the button instead).
        const id = Date.now();
        setRoomCheer({ name: m.name, k: m.k, id });
        setTimeout(() => setRoomCheer((c) => (c?.id === id ? null : c)), 4000);
        break;
      }
      case "error":
        if (m.ref === "cheer") {
          setCheers((c) => {
            const q = Object.keys(c).find((k) => c[Number(k)] === "sending");
            return q == null ? c : { ...c, [q]: m.error };
          });
          break;
        }
        // A resent tap the server already took: it counts, keep it on screen.
        if (m.ref === "answer" && /already answered/.test(m.error) && tap.current) {
          const t = tap.current;
          setAnswers((a) => ({ ...a, [t.q]: t.choice }));
          tap.current = null;
          setPending(null);
          break;
        }
        if (m.ref === "answer" || m.ref === "hello") setPending(null);
        if (m.ref === "answer") tap.current = null;
        if (m.ref === "hello" && !FATAL_HELLO.test(m.error)) setHelloErr(m.error);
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
    tap.current = { q, choice, invoice };
    live.current?.send({ t: "answer", q, choice, invoice });
  }

  function sendCheer(q: number) {
    if (cheers[q] === "sending" || cheers[q] === "sent") return;
    setCheers((c) => ({ ...c, [q]: "sending" }));
    live.current?.send({ t: "cheer", q });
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
  // Say "ended" or "no such show" before the join form, not after the wallet has downloaded and started.
  const [preFatal, setPreFatal] = useState("");
  useEffect(() => {
    if (joined) return;
    getJson<StateMsg>(`/api/shows/${showId}`)
      .then((s) => {
        setPreview(s);
        if (s.show.status === "ended" || s.show.status === "settled") setPreFatal("show has ended");
        else if (s.show.players >= s.show.maxPlayers) setPreFatal("this show is full");
      })
      .catch((e) => {
        if (/no such show|not found/i.test((e as Error).message)) setPreFatal("there's no show with this code");
      });
  }, [joined, showId]);

  // ------------------------------------------------------------------ render

  if (problem) return <Unsupported problem={problem} />;
  if (lock === "busy") return <BusyTab />;

  if (!fatal && preFatal && !joined) return <Fatal error={preFatal} showId={showId} title={preview?.show.title} />;
  if (fatal) return <Fatal error={fatal} showId={showId} maxPlayers={preview?.show.maxPlayers} title={preview?.show.title} />;

  if (!joined) {
    const ps = preview?.show;
    const lateQ = ps && (ps.phase === "question" || ps.phase === "locked" || ps.phase === "reveal") ? ps.currentQ : null;
    return (
      <Shell>
        <form
          className="p-join"
          data-bot="join"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            unlockFx();
            lsSet("gbam-name", name.trim());
            lsSet(joinedKey(showId), String(Date.now()));
            setJoined(true);
          }}
        >
          <div className="p-hero">
            {lateQ != null ? (
              <span className="c-chip light p-live">
                <span className="p-live-dot" aria-hidden /> Live now
              </span>
            ) : (
              <div className="p-hero-kicker">{ps?.title === SOLO_TITLE ? "Your solo round" : "You're invited to"}</div>
            )}
            <h1 className="serif p-hero-title">{ps?.title === SOLO_TITLE ? "Warm-up" : (ps?.title ?? "A Clink! show")}</h1>
            {ps && (
              <div className="p-chips">
                {ps.phase === "lobby" && <PoolBadge escrow={ps.escrow} />}
                <span className="c-chip">
                  {ps.total} questions · {ckb(ps.prize)} CKB each
                </span>
              </div>
            )}
            {ps && ps.players > 0 && <WhoIsIn roster={preview?.roster} players={ps.players} />}
            {lateQ != null && ps && (
              <p className="p-hero-note">
                Question {lateQ + 1} of {ps.total} is on now. Join and you're in from the next question you can answer.
              </p>
            )}
          </div>
          {isIOS() && <p className="p-status">{IOS_NOTE}</p>}
          <div className="p-join-form">
            <label className="p-label" htmlFor="p-name">
              Your name
            </label>
            <div className="p-name-row">
              <Avatar name={name || "?"} size={44} />
              <input id="p-name" className="p-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="e.g. Ada" autoFocus autoComplete="nickname" />
            </div>
            <button className="c-btn" disabled={!name.trim()}>
              Join the show <ArrowIcon />
            </button>
            <p className="p-fine">No sign-up, no app. We make a wallet for you in this browser. Prizes are test CKB: no cash value, and every one really moves.</p>
            <a className="p-fine-link" href="/wallet">
              Your wallet and cash-out →
            </a>
          </div>
        </form>
      </Shell>
    );
  }

  if (w.boot === "error")
    return (
      <Shell>
        <Notice
          title="Your wallet couldn't start"
          actions={
            <button className="c-btn" onClick={() => location.reload()}>
              <RetryIcon /> Try again
            </button>
          }
        >
          <p className="p-error-detail">{w.bootError}</p>
          <p className="p-body">Clink! needs a recent Chrome or Edge. Private or in-app browsers may block it. Try opening the link in your main browser.</p>
        </Notice>
      </Shell>
    );

  const show = state?.show;
  const q = state?.question;
  const reveal = state?.reveal;
  const ready = stage.stage === "ready";
  const live_ = show && show.phase !== "ended";
  const meName = me?.name || lsGet("gbam-name") || name;

  return (
    <Shell connected={connected} balance={ready && channel ? channel.local : undefined} home={!live_}>
      {notice && (
        <button className="p-toast" onClick={() => setNotice("")}>
          {notice}
        </button>
      )}
      {w.boot === "up" && live_ && <HubLine hubLink={w.hubLink} hubOk={show?.hubOk} />}

      {(!show || show.phase === "lobby") && (
        <Lobby solo={!!solo} helloErr={helloErr} show={show} me={meName} myKey={me?.k} roster={state?.roster} clock={clock} ready={ready} boot={w.boot} stage={stage} cfg={cfg} onRetry={retryOnboarding} />
      )}

      {show && q && (show.phase === "question" || show.phase === "locked" || show.phase === "reveal") && (
        <section className={`p-q phase-${show.phase}`} data-bot="question" data-q={`${q.q + 1}/${show.total}`} data-revealed={reveal?.q === q.q ? "" : undefined}>
          <div className="p-qhead">
            <span className="p-qnum">
              Q{q.q + 1} of {show.total}
            </span>
            <span className="c-chip p-prize">
              <span className="c-coin" aria-hidden />
              {ckb(show.prize)} CKB
            </span>
          </div>
          {!(reveal?.q === q.q) && (
            <div className="p-timer-row">
              <Countdown deadline={show.phase === "question" ? show.deadline : null} secs={show.questionSecs} now={clock} />
              <span className="p-answered">
                {show.answered} of {show.players} answered
              </span>
            </div>
          )}
          <h1 className={`serif p-qtext${q.text.length > 90 ? " long" : ""}${answers[q.q] != null && !reveal ? " dim" : ""}`} aria-live="polite">
            {q.text}
          </h1>

          {reveal?.q === q.q ? (
            <>
              <Reveal
                q={q}
                reveal={reveal}
                mine={answers[q.q]}
                known={answersKnown}
                payout={payouts[q.q]}
                ready={ready}
                celebrate={flash?.q === q.q ? flash.payoutId : null}
                showId={showId}
                remaining={show.total - q.q - 1}
                prize={show.prize}
                me={me ?? { name: meName, k: "" }}
                cheer={cheers[q.q]}
                onCheer={() => sendCheer(q.q)}
              />
              {roomCheer && roomCheer.k !== me?.k && (
                <p className="p-cheer-line" role="status">
                  <Avatar name={roomCheer.name} colourKey={roomCheer.k} size={22} /> {roomCheer.name} cheers the room
                </p>
              )}
              <BetweenRounds q={q.q} board={board} mine={myRank} me={me ?? { name: meName, k: "" }} />
            </>
          ) : (
            <div className="p-choices">
              {q.choices.map((c, i) => {
                const mine = answers[q.q] === i || pending === i;
                const answered = answers[q.q] != null || pending != null;
                return (
                  <button
                    key={i}
                    className={`p-choice${mine ? " mine" : answered ? " off" : ""}`}
                    data-bot="choice"
                    disabled={show.phase !== "question" || answered || w.boot !== "up"}
                    onClick={() => {
                      unlockFx();
                      choose(q.q, i);
                    }}
                    aria-pressed={mine}
                  >
                    <span className="p-shape">
                      <Shape i={i} size={mine ? 16 : 14} />
                    </span>
                    <span className="p-choice-t">{c}</span>
                    {mine && (
                      <span className="p-locked">
                        <LockIcon size={14} /> {pending === i ? "Locking…" : "Locked in"}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {reveal?.q !== q.q && <PreRevealLine known={answersKnown} mine={answers[q.q]} pending={pending} phase={show.phase} />}

          {stage.stage === "failed" ? (
            <div className="p-status warn">
              Couldn't open your prize channel{stage.detail ? `: ${stage.detail}` : ""}. Your right answers are still recorded.{" "}
              <button className="c-link" onClick={retryOnboarding}>
                Retry
              </button>
            </div>
          ) : (
            !ready && (
              <div className="p-status">
                <span className="p-dot" aria-hidden /> Prize channel {stageLabel(stage.stage)}. Play on: anything you win is paid as soon as it's ready.
              </div>
            )
          )}
        </section>
      )}

      {show && show.phase === "ended" && (
        <EndOfShow
          me={meName}
          won={won}
          correct={correct}
          total={show.total}
          fastest={paid.reduce<number | null>((m, p) => (p.latencyMs == null ? m : m == null ? p.latencyMs : Math.min(m, p.latencyMs)), null)}
          owed={owed}
          troubled={troubled}
          showId={showId}
        >
          {channel && channel.state === "ChannelReady" && (
            <div className="c-card c-rows p-ledger">
              <div>
                <span>Winnings this show</span>
                <b>{ckb(won)} CKB</b>
              </div>
              <div>
                <span>In your prize channel</span>
                <b>{ckb(channel.local)} CKB</b>
              </div>
              <div className="mute">
                <span>Plus your channel reserve</span>
                <b>100 CKB</b>
              </div>
            </div>
          )}
          <CashOut
            wallet={wallet}
            channel={channel}
            setChannel={w.setChannel}
            hubLink={w.hubLink}
            offerKeep
            owed={owed.length}
            onStarted={(channelId) => live.current?.send({ t: "cashout_started", channelId })}
          />
          {wallet && <p className="p-fine mono">Your address: {short(wallet.node.address, 10)}</p>}
        </EndOfShow>
      )}
    </Shell>
  );
}

function stageLabel(s: Stage) {
  return { new: "starting", grant_queued: "funding queued", granting: "funding your wallet", open_queued: "waiting to open", opening: "opening", ready: "ready", failed: "failed" }[s];
}

/** Can't (re)join: ended, full, or unknown show. */
function Fatal({ error, showId, maxPlayers, title }: { error: string; showId: string; maxPlayers?: number; title?: string }) {
  const wallet = (
    <a className="c-btn ghost" href="/wallet">
      Open my wallet
    </a>
  );
  if (/ended/.test(error))
    return (
      <Shell>
        <Notice
          title="This show has wrapped."
          actions={
            <>
              <a className="c-btn" href={`/proof/${showId}`}>
                See results and receipts
              </a>
              {wallet}
            </>
          }
        >
          <p className="p-body">{title ? `${title} has ended.` : "This show has ended."} Every payout is listed on its proof page.</p>
        </Notice>
      </Shell>
    );
  if (/full/.test(error))
    return (
      <Shell>
        <Notice title={maxPlayers ? `Full house. All ${maxPlayers} seats are taken.` : "Full house. Every seat is taken."} actions={wallet}>
          <p className="p-body">The host set a player limit and it's reached. You can still follow along on the big screen.</p>
        </Notice>
      </Shell>
    );
  return (
    <Shell>
      <Notice title="Can't join this show" actions={wallet}>
        <p className="p-body">{error[0].toUpperCase() + error.slice(1)}. Check the link or scan the QR code again.</p>
      </Notice>
    </Shell>
  );
}

/** "Jonas, Amara and 211 others are in", with their coins. */
function WhoIsIn({ roster, players }: { roster?: Roster; players: number }) {
  const names = roster?.people.slice(0, 2).map((x) => x.name) ?? [];
  let line: string;
  if (names.length === 0 || names.length < Math.min(players, 2)) line = `${players} ${players === 1 ? "player is" : "players are"} in`;
  else if (players === 1) line = `${names[0]} is in`;
  else if (players === 2) line = `${names[0]} and ${names[1]} are in`;
  else line = `${names[0]}, ${names[1]} and ${players - 2} other${players - 2 > 1 ? "s" : ""} are in`;
  return (
    <div className="p-in">
      <CoinPile people={roster?.people.slice(0, 3) ?? []} anon={roster ? 0 : Math.min(players, 3)} size={28} overlap />
      <span>{line}</span>
    </div>
  );
}

/** A pile of player coins with their initials; `anon` plain coins when only a count is known. */
function CoinPile({ people, anon = 0, size = 40, overlap = false, me, myKey }: { people: Person[]; anon?: number; size?: number; overlap?: boolean; me?: string; myKey?: string }) {
  return (
    <div className={`p-pile${overlap ? " overlap" : ""}`} aria-hidden>
      {people.map((x, i) => (
        <Avatar key={`${x.k}${i}`} name={x.name} colourKey={x.k} size={size} className="p-pcoin" />
      ))}
      {Array.from({ length: anon }, (_, i) => (
        <span key={`a${i}`} className="p-pcoin" style={{ width: size, height: size, background: `var(--coin-${(i * 3 + 1) % 5})` }} />
      ))}
      {me && <Avatar name={me} colourKey={myKey || me} size={Math.round(size * 1.3)} me />}
    </div>
  );
}

function Lobby(p: {
  solo?: boolean;
  helloErr?: string;
  show: StateMsg["show"] | undefined;
  me: string;
  myKey?: string;
  roster?: Roster;
  clock: () => number;
  ready: boolean;
  boot: string;
  stage: { stage: Stage; detail: string | null; grantTx: string | null };
  cfg: AppConfig | null;
  onRetry: () => void;
}) {
  const { show, ready } = p;
  const [why, setWhy] = useState(false);
  useTicker(show?.startsAt != null, 500);
  const left = untilStart(show?.startsAt, p.clock());
  if (!ready)
    return (
      <section className="p-setup" data-bot="setup" data-pre={show ? undefined : ""}>
        <div className="p-setup-head">
          <Avatar name={p.me} size={64} />
          <div>
            <h1 className="serif p-h2">Getting you ready, {p.me}</h1>
            <p className="p-sub">First time only: one to three minutes.</p>
          </div>
        </div>
        {show && (
          <div className="p-chips pad">
            <PoolBadge escrow={show.escrow} />
            <span className="c-chip">
              {show.title} · {show.total} questions · {ckb(show.prize)} CKB each
            </span>
            {left != null && <span className="c-chip">Starts in {fmtCountdown(left)}</span>}
          </div>
        )}
        <Stepper boot={p.boot} stage={p.stage} cfg={p.cfg} onRetry={p.onRetry} />
        <button className="c-link p-why" onClick={() => setWhy(true)}>
          Why does this take a few minutes?
        </button>
        {!show && p.helloErr && (
          <div className="p-status warn" role="alert">
            <span>{p.helloErr}</span>
            <button className="c-link" onClick={p.onRetry}>
              Try again
            </button>
          </div>
        )}
        <div className="p-actions">
          <p className="p-body soft">
            {!show
              ? "Connecting to the show…"
              : p.solo
                ? "Stay on this page. Your solo round starts by itself when this finishes: 3 questions, 10 test CKB for each right answer, then you can cash out."
                : "Stay on this page: it becomes the lobby. Anything you win is paid the moment this finishes."}
          </p>
        </div>
        {why && <WhySheet onClose={() => setWhy(false)} />}
      </section>
    );
  return (
    <section className="p-lobby" data-bot="lobby">
      <div className="p-lobby-head">
        <span className="p-lobby-title">{show?.title}</span>
        <span className="c-chip ok">✓ Ready</span>
      </div>
      {left != null ? (
        <div className="p-lobby-big">
          <div className="p-sub" aria-hidden>
            Starts in
          </div>
          <div className="serif p-lobby-count tnum" role="timer" aria-label={`Starts in ${sayCountdown(left)}`}>
            {fmtCountdown(left)}
          </div>
        </div>
      ) : (
        <div className="p-lobby-big">
          <div className="p-sub">{p.solo ? "Your round starts in a moment" : show?.startsAt != null ? "Starting any moment" : "Waiting for the host to start"}</div>
          <h1 className="serif p-lobby-name">{show?.title}</h1>
        </div>
      )}
      {show && (
        <div className="p-chips pad">
          <PoolBadge escrow={show.escrow} />
          <span className="c-chip">
            {show.total} questions · {ckb(show.prize)} CKB each
          </span>
        </div>
      )}
      <div className="p-lobby-room">
        <LobbyPile show={show} roster={p.roster} me={p.me} myKey={p.myKey} />
      </div>
      <div className="p-lobby-foot">
        <div className="p-count">{show?.players ?? 0} in the room</div>
        <div className="p-sub">Keep this tab open and in front. Your screen stays awake.</div>
        {show && (
          <div className="p-fine mono" title="sha256 of the questions, answers and a secret salt; revealed after the show">
            Answer key locked: {short(show.commitment, 8)}
          </div>
        )}
      </div>
    </section>
  );
}

/** The room's coins: initials of the most recent joiners, yours ringed, "+N" for the rest. */
function LobbyPile({ show, roster, me, myKey }: { show: StateMsg["show"] | undefined; roster?: Roster; me: string; myKey?: string }) {
  const MAX = 39;
  const others = (roster?.people ?? []).filter((x) => !myKey || x.k !== myKey).slice(0, MAX);
  const total = show?.players ?? 0;
  // Coins we know nothing about (beyond the roster cap): anonymous, then a count.
  const anon = roster ? 0 : Math.max(0, Math.min(total - 1, MAX));
  const rest = Math.max(0, total - 1 - others.length - anon);
  return (
    <>
      <CoinPile people={others} anon={anon} me={me} myKey={myKey} />
      {rest > 0 && <div className="p-pile-more tnum">+{rest} more</div>}
    </>
  );
}

function WhySheet({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ref.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", esc);
    return () => removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="p-scrim" onClick={onClose}>
      <div className="p-sheet" role="dialog" aria-modal="true" aria-labelledby="why-t" onClick={(e) => e.stopPropagation()}>
        <span className="p-grab" aria-hidden />
        <h2 id="why-t" className="serif">
          Why does this take a few minutes?
        </h2>
        <ol className="p-why-list">
          <li>Your wallet is a real Fiber node running in this tab. The first time, the show sends it a small grant and opens a private prize channel to it. Both are written to the blockchain, which takes one to three minutes, longer when many join at once.</li>
          <li>After that, every prize travels inside the channel: no block to wait for, so it arrives in about a second.</li>
          <li>Next show, you're ready in seconds.</li>
        </ol>
        <button ref={ref} className="c-btn dark" onClick={onClose}>
          Got it
        </button>
      </div>
    </div>
  );
}

function Stepper({ boot, stage, cfg, onRetry }: { boot: string; stage: { stage: Stage; detail: string | null; grantTx: string | null }; cfg: AppConfig | null; onRetry: () => void }) {
  const s = stage.stage;
  const order: Stage[] = ["new", "grant_queued", "granting", "open_queued", "opening", "ready"];
  const at = order.indexOf(s);
  const failed = s === "failed";
  const steps = [
    { label: "Starting your wallet", done: boot === "up", active: boot === "booting" || boot === "idle" },
    {
      label: "Welcome grant received",
      sub: cfg ? `${ckb(cfg.grant)} CKB, yours to keep` : undefined,
      done: at >= 3 || s === "ready" || (failed && !!stage.grantTx),
      active: s === "grant_queued" || s === "granting",
      link: stage.grantTx,
    },
    {
      label: "Opening your prize channel",
      sub: s === "opening" || s === "open_queued" ? stage.detail ?? undefined : undefined,
      done: s === "ready",
      active: s === "open_queued" || s === "opening",
      failed,
    },
    { label: "Ready to win", done: s === "ready", active: false },
  ];
  return (
    <ol className="c-card p-steps">
      {steps.map((st, i) => (
        <li key={i} className={st.failed ? "failed" : st.done ? "done" : st.active ? "active" : ""}>
          <span className="p-step-dot">{st.failed ? <CrossIcon size={12} colour="var(--bad-soft)" /> : st.done ? <CheckIcon size={16} /> : i + 1}</span>
          <span className="p-step-t">
            <span className="p-step-l">{st.failed ? "Your prize channel didn't open" : st.label}</span>
            {st.failed ? (
              <span className="p-step-s">
                {stage.detail ? `${stage.detail}. ` : ""}You can still play: anything you win is held and paid once it opens.
              </span>
            ) : (
              st.sub && <span className="p-step-s">{st.sub}</span>
            )}
            {st.link && !st.failed && (
              <a className="p-step-s" href={txUrl(st.link)} target="_blank" rel="noreferrer">
                grant tx {short(st.link, 4)}
              </a>
            )}
            {st.active && <span className="p-step-bar" aria-hidden />}
          </span>
        </li>
      ))}
      {failed && (
        <li className="p-step-retry">
          <button className="c-btn" onClick={onRetry}>
            <RetryIcon /> Retry
          </button>
        </li>
      )}
    </ol>
  );
}

function PreRevealLine(p: { known: boolean; mine: number | undefined; pending: number | null; phase: string }) {
  let t: string;
  if (!p.known) t = "…";
  else if (p.pending != null) t = "Locking in…";
  else if (p.mine != null) t = "Locked in. Wait for the reveal…";
  else t = p.phase === "question" ? "Tap your answer. One tap locks it." : "Time's up";
  return (
    <p className="p-result" role="status" data-bot="result" data-result={t}>
      {t}
    </p>
  );
}

/** After the reveal: the Clink! moment, or the honest state of the payout, or "not this one". */
function Reveal(p: {
  q: NonNullable<StateMsg["question"]>;
  reveal: NonNullable<StateMsg["reveal"]>;
  mine: number | undefined;
  known: boolean;
  payout?: PayoutMsg;
  ready: boolean;
  celebrate: number | null;
  showId: string;
  remaining: number;
  prize: number;
  me: Person;
  cheer?: "sending" | "sent" | string;
  onCheer: () => void;
}) {
  const { q, reveal, mine, payout: po } = p;
  const total = reveal.counts.reduce((s, n) => s + n, 0) || 1;
  const right = q.choices[reveal.answer];
  const others = Math.max(0, reveal.counts[reveal.answer] - 1);
  // Named coins of other winners (the server sends the first few), shown next to yours.
  const withYou = (reveal.winners ?? []).filter((x) => x.k !== p.me.k).slice(0, Math.min(3, others));
  const dist = (
    <ul className="p-dist" aria-label="How the room answered">
      {q.choices.map((c, i) => {
        const share = reveal.counts[i] / total;
        return (
          <li key={i} className={i === reveal.answer ? "right" : ""}>
            <Shape i={i} size={12} />
            <span className="p-dist-l">
              {c}
              {i === reveal.answer ? " ✓" : ""}
            </span>
            <span className="p-dist-bar">
              <span style={{ width: `${Math.max(2, share * 100)}%` }} />
            </span>
            <span className="p-dist-n">{Math.round(share * 100)}%</span>
          </li>
        );
      })}
    </ul>
  );
  const next = p.remaining > 0 ? `${p.remaining} question${p.remaining > 1 ? "s" : ""} left, ${ckb(p.prize * p.remaining)} CKB still up for grabs.` : "That was the last question.";

  if (!p.known) return <p className="p-result">…</p>;
  if (mine == null)
    return (
      <div className="p-out" role="status" data-bot="result" data-result="No answer this time.">
        <p className="p-body">
          No answer this time. It's <b className="gold">{right}</b>.
        </p>
        {dist}
        <p className="p-body soft">{next}</p>
      </div>
    );
  if (mine !== reveal.answer)
    return (
      <div className="p-out" role="status" data-bot="result" data-result="Not this one.">
        <div className="p-wrong">
          <span className="p-x" aria-hidden>
            <CrossIcon size={22} colour="var(--mute)" />
          </span>
          <h2 className="serif">Not this one.</h2>
          <p className="p-body soft">
            You picked {q.choices[mine]}. It's <b className="gold">{right}</b>.
          </p>
        </div>
        {dist}
        <p className="p-body">{next} Next one's yours.</p>
      </div>
    );

  // Right answer. Only a confirmed payment gets the coin, the ring and the sound.
  if (po?.status === "success")
    return (
      <div className="p-out" role="status" data-bot="result" data-result={`+${ckb(po.amount)} CKB · Clink!${po.latencyMs != null ? ` (${ms(po.latencyMs)})` : ""}`}>
        <Moment key={p.celebrate ?? "still"} amount={po.amount} latencyMs={po.latencyMs} animate={p.celebrate != null} />
        <div className="c-card p-with">
          <CoinPile people={withYou} anon={withYou.length ? 0 : Math.min(others, 3)} size={30} overlap me={p.me.name} myKey={p.me.k} />
          <span>
            <b>{others > 0 ? `You and ${others} other${others > 1 ? "s" : ""}` : "You"}</b> got {right}.
          </span>
        </div>
        {dist}
        <div className="p-win-actions">
          <button type="button" className="c-btn ghost sm p-cheer" onClick={p.onCheer} disabled={p.cheer === "sending" || p.cheer === "sent"}>
            <GlassesIcon /> {p.cheer === "sent" ? "Cheers sent" : p.cheer === "sending" ? "Cheers…" : "Cheers the room"}
          </button>
          <a className="c-btn ghost sm" href={`/proof/${p.showId}`}>
            Receipt
          </a>
        </div>
        {p.cheer && p.cheer !== "sending" && p.cheer !== "sent" && (
          <p className="p-fine" role="status">
            {p.cheer[0].toUpperCase() + p.cheer.slice(1)}.
          </p>
        )}
      </div>
    );

  let line: string;
  let kind: "sending" | "held" | "failed" = "sending";
  if (!po) line = "Paying…";
  else if (po.status === "abandoned") {
    kind = "failed";
    line = `The payment failed${po.reason ? ` (${po.reason})` : ""}. You still earned it: it's listed on the proof page.`;
  } else if (po.status === "unknown") {
    kind = "failed";
    line = `The payment's outcome is unknown${po.reason ? ` (${po.reason})` : ""}. It's listed on the proof page.`;
  } else if (po.status === "waiting") {
    kind = "held";
    line = po.reason?.startsWith("prize channel full")
      ? "Your prize channel is full. Cash out at the end, then open this show's link again: it's paid into your new channel."
      : po.attempts > 0
        ? "The first try failed. It's retried as soon as your wallet is reachable."
        : p.ready
          ? "Paid as soon as your wallet is reachable: keep this tab open and in front."
          : "It'll be paid the moment your prize channel opens.";
  } else if (po.status === "inflight" && po.reason) line = `Still in flight (${po.reason}). It's listed on the proof page.`;
  else line = po.attempts > 1 ? `Sending… (try ${po.attempts})` : "Sending…";

  return (
    <div className="p-out" role="status" data-bot="result" data-result={`Right! ${line}`}>
      <div className="p-right">✓ Right answer: {right}</div>
      <div className={`p-pend ${kind}`}>
        <span className="p-pend-icon" aria-hidden>
          {kind === "failed" ? <WarnIcon size={26} /> : kind === "held" ? <span className="p-ring-o" /> : <span className="p-clock" />}
        </span>
        <div>
          <div className="p-pend-amt">{ckb(po?.amount ?? p.prize)} CKB</div>
          <div className="p-pend-st">{kind === "failed" ? "Didn't go through" : kind === "held" ? "Held for you" : "Sending"}</div>
        </div>
      </div>
      <p className="p-body soft">{line}</p>
      <p className="p-fine">It's not in your total until it lands.</p>
    </div>
  );
}

function GlassesIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M8 2h5l-1 8a3 3 0 0 1-3 0L8 2zM10.5 10v8M8 22h5M16 4h5l-1 8a3 3 0 0 1-3 0l-1-8zM18.5 12v6M16 22h5" />
    </svg>
  );
}

/**
 * Between rounds (after the reveal): your place, the top four, your row pinned if you're further
 * down. Score is CKB won; every number comes from the server's leaderboard and my_rank messages.
 */
function BetweenRounds({ q, board, mine, me }: { q: number; board: BoardMsg | null; mine: MyRankMsg | null; me: Person }) {
  if (!board || board.afterQ !== q || board.ranked === 0) return null;
  const my = mine && mine.afterQ === q ? mine : null;
  const top = board.top.slice(0, 4);
  const isMe = (r: BoardMsg["top"][number]) => (me.k ? r.k === me.k : my?.rank === r.rank);
  const iAmTop = top.some(isMe);
  const notes: string[] = [];
  if (my?.rank != null && my.prevRank != null && my.prevRank !== my.rank) {
    const d = my.prevRank - my.rank;
    notes.push(`${d > 0 ? "Up" : "Down"} ${Math.abs(d)} place${Math.abs(d) > 1 ? "s" : ""}`);
  }
  if (my && my.streak >= 2) notes.push(`${my.streak} in a row`);
  return (
    <section className="p-board" aria-label="Leaderboard">
      {my?.rank != null ? (
        <div className="p-board-me">
          <Avatar name={me.name} colourKey={me.k || me.name} size={60} />
          <div>
            <div className="serif p-board-rank tnum">#{my.rank}</div>
            <div className="p-sub">{notes.length ? notes.join(" · ") : `of ${my.ranked} on the board`}</div>
          </div>
        </div>
      ) : (
        <p className="p-board-none">Get one right to get on the board.</p>
      )}
      <ol className="p-board-list">
        {top.map((r) => {
          const you = isMe(r);
          return (
            <li key={r.rank} className={you ? "you" : ""}>
              <span className="p-board-n tnum">{r.rank}</span>
              <Avatar name={r.name} colourKey={r.k} size={32} />
              <span className="p-board-name">
                {r.name}
                {you ? " (you)" : ""}
              </span>
              <span className="p-board-won tnum">{ckb(r.won)} CKB</span>
            </li>
          );
        })}
      </ol>
      <p className="p-board-tie">Ties go to the faster answers</p>
      {my?.rank != null && !iAmTop && (
        <ol className="p-board-list" start={my.rank}>
          <li className="you">
            <span className="p-board-n tnum">{my.rank}</span>
            <Avatar name={me.name} colourKey={me.k || me.name} size={32} />
            <span className="p-board-name">{me.name} (you)</span>
            <span className="p-board-won tnum">{ckb(my.won)} CKB</span>
          </li>
        </ol>
      )}
      <p className="p-fine p-board-foot">Score is CKB won. Everyone who's right gets paid, not just the top four.</p>
    </section>
  );
}

/** The Clink! moment: coin drops, rings expand, "Clink!" stamps, amount and measured speed fade up. */
function Moment({ amount, latencyMs, animate }: { amount: number; latencyMs: number | null; animate: boolean }) {
  return (
    <div className={`p-moment${animate ? " c-anim go" : ""}`} role="status" aria-label={`Paid ${ckb(amount)} CKB${latencyMs != null ? ` in ${ms(latencyMs)}` : ""}`}>
      <span className="p-mring r1" aria-hidden />
      <span className="p-mring r2" aria-hidden />
      <div className="p-mstamp serif" aria-hidden>
        Clink!
      </div>
      <div className="p-mcoin" aria-hidden>
        <svg viewBox="0 0 24 44">
          <rect x="6" y="2" width="12" height="27" rx="6" fill="#8A5A00" opacity="0.85" />
          <circle cx="12" cy="37" r="5.5" fill="#8A5A00" opacity="0.85" />
        </svg>
      </div>
      <div className="p-mamt">
        <span className="serif">+{ckb(amount)} CKB</span>
        {latencyMs != null && <span className="c-chip light">{ms(latencyMs)}</span>}
      </div>
    </div>
  );
}

function EndOfShow(p: {
  me: string;
  won: number;
  correct: number;
  total: number;
  fastest: number | null;
  owed: PayoutMsg[];
  troubled: PayoutMsg[];
  showId: string;
  children: React.ReactNode;
}) {
  const owedAmt = p.owed.reduce((s, x) => s + x.amount, 0);
  const badAmt = p.troubled.reduce((s, x) => s + x.amount, 0);
  return (
    <section className="p-end" data-bot="end">
      <div className="p-sub">That's the show, {p.me}. You won</div>
      <div className="serif p-end-amt" data-bot="won">{ckb(p.won)} CKB</div>
      <div className="p-end-meta">
        {p.correct} of {p.total} right{p.fastest != null ? ` · fastest payout ${ms(p.fastest)}` : ""}
      </div>
      {p.owed.length > 0 && (
        <div className="p-status">
          <span className="p-dot" aria-hidden /> {ckb(owedAmt)} CKB more is still being paid ({p.owed.length} prize{p.owed.length > 1 ? "s" : ""}). Keep this tab open.
        </div>
      )}
      {p.troubled.length > 0 && (
        <div className="c-card c-rows p-ledger">
          <div className="bad">
            <span>
              Not paid ({p.troubled.map((x) => `Q${x.q + 1} ${x.status}${x.reason ? `: ${x.reason}` : ""}`).join("; ")})
            </span>
            <b>{ckb(badAmt)} CKB</b>
          </div>
        </div>
      )}
      {p.children}
      <p className="p-fine">Test CKB. No cash value, but every coin really moved.</p>
      <div className="p-links">
        <a href={`/proof/${p.showId}`}>See the receipts</a>
        <a href="/wallet">Your wallet</a>
      </div>
    </section>
  );
}

function Countdown({ deadline, secs, now }: { deadline: number | null; secs: number; now: () => number }) {
  const [, force] = useState(0);
  useEffect(() => {
    if (deadline == null) return;
    const id = setInterval(() => force((x) => x + 1), 200);
    return () => clearInterval(id);
  }, [deadline]);
  const left = deadline == null ? 0 : Math.max(0, Math.ceil((deadline - now()) / 1000));
  const frac = deadline == null || !secs ? 0 : Math.min(1, Math.max(0, (deadline - now()) / (secs * 1000)));
  const hot = deadline != null && left <= 3;
  return (
    <span className={`p-timer${hot ? " hot" : ""}${deadline == null ? " off" : ""}`} style={{ "--f": `${frac * 100}%` } as React.CSSProperties} role="timer" aria-label={`${left} seconds left`}>
      <span className="tnum">{left}</span>
    </span>
  );
}
