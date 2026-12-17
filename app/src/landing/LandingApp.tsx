// Public landing page at "/" ("Real Rooms" design). Light on purpose: no wallet code is imported here.
import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { ArrowIcon, LockIcon, Shape, Wordmark } from "../lib/brand";
import { clink, unlockFx } from "../lib/fx";

const REPO = "https://github.com/Manuel-dev01/clink";
/** A finished test show (played by labelled bots): answer key check, every payout, on-chain links. */
const SAMPLE_PROOF = "/proof/979a6c9e";

/** Accepts a show link (…/s/<id>, …/screen/<id>, …/proof/<id>) or a bare show code. */
function parseShowId(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const m = s.match(/(?:^|\/)(?:s|screen|proof)\/([A-Za-z0-9_-]+)/);
  const id = m ? m[1] : s;
  return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null;
}

// Decorative "someone just got paid" bubbles over the hero photo (sample names and amount).
const SPOTS: [number, number][] = [[18, 30], [32, 22], [46, 35], [60, 26], [74, 33], [86, 24], [25, 45], [52, 48], [68, 44], [40, 28], [80, 42], [12, 38]];
const NAMES = ["Maya", "Jonas", "Amara", "Kofi", "Lena", "Rafael", "Sung-min", "Priya", "Tomás", "Aiko", "Noah", "Zara"];
type Bubble = { id: number; x: number; y: number; who: string; born: number };

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));

export function LandingApp() {
  const [sound, setSound] = useState(false);
  const soundRef = useRef(false);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const joinRef = useRef<HTMLDialogElement>(null);

  const navRef = useRef<HTMLElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const hostsRef = useRef<HTMLElement>(null);

  const toggleSound = () => {
    const on = !soundRef.current;
    soundRef.current = on;
    setSound(on);
    if (on) {
      unlockFx();
      clink(0.25);
    }
  };
  const openJoin = () => joinRef.current?.showModal();

  useEffect(() => {
    const nav = navRef.current, hero = heroRef.current, stack = stackRef.current, strip = stripRef.current;
    const sticky = stickyRef.current, track = trackRef.current, hosts = hostsRef.current;
    if (!nav || !hero || !stack || !strip || !sticky || !track || !hosts) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
    const cards = [...stack.querySelectorAll<HTMLElement>("[data-card]")];

    // Film strip: pinned and driven by vertical scroll. Without JS (or with reduced motion) it is a plain swipeable row.
    const pinned = !reduce;
    let maxShift = 0;
    if (pinned) strip.classList.add("is-pinned");
    const measure = () => {
      if (!pinned) return;
      maxShift = Math.max(0, track.scrollWidth - sticky.clientWidth);
      strip.style.height = `${sticky.offsetHeight + maxShift}px`;
    };

    let raf = 0;
    const update = () => {
      raf = 0;
      nav.classList.toggle("is-scrolled", scrollY > 40);
      if (reduce) return;
      const vh = innerHeight;
      const hr = hero.getBoundingClientRect();
      if (hr.bottom > 0) hero.style.setProperty("--sy", String(Math.round(scrollY)));
      cards.forEach((c, i) => {
        const next = cards[i + 1];
        if (!next) return;
        const k = clamp(1 - (next.getBoundingClientRect().top - c.getBoundingClientRect().top) / vh);
        c.style.transform = k ? `scale(${1 - k * 0.06})` : "";
        c.style.filter = k ? `brightness(${1 - k * 0.5})` : "";
      });
      if (pinned) {
        const r = strip.getBoundingClientRect();
        const span = r.height - sticky.offsetHeight;
        const p = span > 0 ? clamp(-r.top / span) : 0;
        track.style.transform = `translate3d(${(-p * maxShift).toFixed(1)}px,0,0)`;
      }
      const h = hosts.getBoundingClientRect();
      if (h.bottom > 0 && h.top < vh) hosts.style.setProperty("--hy", clamp(-h.top * 0.06, -60, 60).toFixed(1));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const onResize = () => {
      measure();
      onScroll();
    };

    // Hero spotlight: colour shows through where the cursor is (on touch screens it follows the latest bubble).
    let cx = 70, cy = 40, tx = 70, ty = 40, sraf = 0;
    const paint = () => {
      hero.style.setProperty("--cx", cx.toFixed(2));
      hero.style.setProperty("--cy", cy.toFixed(2));
    };
    const step = () => {
      cx += (tx - cx) * 0.1;
      cy += (ty - cy) * 0.1;
      paint();
      sraf = Math.abs(tx - cx) + Math.abs(ty - cy) > 0.05 ? requestAnimationFrame(step) : 0;
    };
    const aim = (x: number, y: number) => {
      tx = x;
      ty = y;
      if (reduce) {
        cx = x;
        cy = y;
        paint();
      } else if (!sraf) sraf = requestAnimationFrame(step);
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const r = hero.getBoundingClientRect();
      if (e.clientY < r.top || e.clientY > r.bottom) return;
      aim(((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100);
    };

    let n = 0;
    const pop = () => {
      if (document.hidden || hero.getBoundingClientRect().bottom <= 0) return;
      const [x, y] = SPOTS[n % SPOTS.length];
      const who = NAMES[n % NAMES.length];
      const now = Date.now();
      const id = n++;
      setBubbles((b) => [...b.filter((o) => now - o.born < 2800), { id, x, y, who, born: now }]);
      if (!fine && !reduce) aim(x, y);
      if (soundRef.current) clink(0.12, 0.95 + Math.random() * 0.2);
    };
    const iv = setInterval(pop, reduce ? 2400 : 900);

    measure();
    update();
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", onResize);
    if (fine) addEventListener("pointermove", onMove, { passive: true });
    return () => {
      clearInterval(iv);
      cancelAnimationFrame(raf);
      cancelAnimationFrame(sraf);
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", onResize);
      removeEventListener("pointermove", onMove);
    };
  }, []);

  return (
    <div className="lp">
      <header ref={navRef} className="lp-nav">
        <Wordmark size={24} href="/" />
        <button type="button" className="lp-sound" onClick={toggleSound}>
          <SpeakerIcon on={sound} />
          <span className="lp-sound-txt">{sound ? "Sound on" : "Sound off"}</span>
        </button>
        <button type="button" className="lp-nav-join" onClick={openJoin}>
          Join a show
        </button>
      </header>

      <main>
        {/* ---------- hero */}
        <section ref={heroRef} className="lp-hero" aria-labelledby="lp-hero-title">
          <img className="lp-hero-bw" src="/img/crowd-phones.jpg" alt="A crowd at a live event holding up their phones" fetchPriority="high" />
          <img className="lp-hero-colour" src="/img/crowd-phones.jpg" alt="" aria-hidden />
          <div className="lp-bubbles" aria-hidden>
            {bubbles.map((b) => (
              <div key={b.id} className="lp-bubble" style={{ left: `${b.x}%`, top: `${b.y}%` }}>
                <span>{b.who[0]}</span>
                {b.who} +10 CKB
              </div>
            ))}
          </div>
          <div className="lp-hero-fade" />
          <div className="lp-hero-body">
            <h1 id="lp-hero-title" className="lp-hero-title">
              Answer right. Get paid <i>in a second.</i>
            </h1>
            <div className="lp-hero-row">
              <p className="lp-hero-lede">
                Clink! turns any live event into a game show where every correct answer is paid in about a second, straight to the player's phone, with
                nothing to install.
              </p>
              <Ctas onJoin={openJoin} />
              <p className="lp-hero-hint">Move your cursor through the crowd. (Sample names.)</p>
            </div>
          </div>
        </section>

        {/* ---------- how it works */}
        <section className="lp-how" aria-labelledby="lp-how-title">
          <div className="lp-how-head">
            <h2 id="lp-how-title" className="lp-display">
              How it works
            </h2>
            <p>Three moments. The whole room plays them together.</p>
          </div>
          <div ref={stackRef} className="lp-stack">
            <article data-card="" className="lp-card lp-card-1">
              <img className="lp-cover" src="/img/hands.jpg" alt="An audience raising their hands" loading="lazy" />
              <div className="lp-card-shade" />
              <div className="lp-card-text">
                <div className="lp-card-num" aria-hidden>1</div>
                <h3>Scan. Pick a name.</h3>
                <p>
                  Point a camera at the big screen. A wallet starts in your browser and a welcome grant lands, yours to keep. One to three minutes, first
                  time only.
                </p>
              </div>
            </article>
            <article data-card="" className="lp-card lp-card-2">
              <img className="lp-cover" src="/img/darkroom.jpg" alt="People lit by their phone screens in a dark room" loading="lazy" />
              <div className="lp-card-shade" />
              <div className="lp-answers" aria-hidden>
                <span><Shape i={0} size={14} /> Jupiter</span>
                <span className="on"><Shape i={1} size={14} /> Saturn</span>
                <span><Shape i={2} size={14} /> Neptune</span>
                <span><Shape i={3} size={14} /> Uranus</span>
              </div>
              <div className="lp-card-text">
                <div className="lp-card-num" aria-hidden>2</div>
                <h3>Tap the right answer.</h3>
                <p>Up to four choices on every phone, a countdown on the big screen. Everyone who gets it right wins.</p>
              </div>
            </article>
            <article data-card="" className="lp-card lp-card-3">
              <img className="lp-cover" src="/img/bokeh.jpg" alt="A blurred audience raising their hands towards a speaker on stage" loading="lazy" />
              <div className="lp-card-text">
                <div className="lp-card-num" aria-hidden>3</div>
                <h3>Clink. It lands.</h3>
                <p>About a second after the reveal, the prize is on your phone. Cash out at the end, or keep it for next time.</p>
                <div className="lp-card-amount" aria-hidden>
                  +10 CKB<span>≈ 1 s</span>
                </div>
              </div>
            </article>
          </div>
        </section>

        {/* ---------- run it anywhere */}
        <section ref={stripRef} className="lp-strip" aria-labelledby="lp-strip-title">
          <div ref={stickyRef} className="lp-strip-sticky">
            <div className="lp-strip-head">
              <h2 id="lp-strip-title" className="lp-display">
                Run it <i>anywhere.</i>
              </h2>
              <span>Scroll the reel <span aria-hidden>→</span></span>
            </div>
            <div className="lp-strip-view">
              <div ref={trackRef} className="lp-strip-track">
                <Frame img="crowd-phones" alt="A crowd at a live event holding up their phones" kind="Campus halls and clubs" line="Quiz night, a projector, a room full of phones." badge="Clink! +10 CKB" gold />
                <Frame img="conference" alt="A conference audience seated in a hall" kind="Conferences and meetups" line="Five questions between talks." badge="Q3 · 0:08" />
                <Frame img="stream" alt="A streaming desk with a mixer and lights" kind="Community calls and livestreams" line="Chat plays along. Chat gets paid." badge="Join from a link" gold />
                <Frame img="classroom" alt="People seated in a classroom" kind="Classrooms and workshops" line="Revision that rewards the whole room." />
                <Frame img="hands" alt="An audience raising their hands" kind="Brand activations and all-hands" line="The part of the meeting people remember." />
                <Frame img="panel" alt="A panel discussion on stage" kind="Crypto community AMAs" line="Prove people were listening." />
              </div>
            </div>
          </div>
        </section>

        {/* ---------- for hosts */}
        <section ref={hostsRef} className="lp-hosts" aria-labelledby="lp-hosts-title">
          <img className="lp-hosts-bg" src="/img/panel.jpg" alt="A panel discussion on stage" loading="lazy" />
          <div className="lp-hosts-body">
            <div className="lp-hosts-copy">
              <p className="lp-eyebrow">For hosts</p>
              <h2 id="lp-hosts-title" className="lp-display">
                You run the room. We run the payouts.
              </h2>
              <p className="lp-hosts-lede">Type in your questions, set the prize per right answer, plug in the projector. Start, Reveal, Next.</p>
              <a className="c-btn lp-btn-light" href="/host">
                Create a show <ArrowIcon size={18} />
              </a>
            </div>
            <figure className="lp-console">
              <div
                className="lp-console-panel"
                role="img"
                aria-label="Illustration of the host console during a show: question 4 of 10 is live, the prize pool is locked, with Reveal answer and Next buttons."
              >
                <div className="lp-console-top">
                  <span className="lp-dot" />
                  Live · Q4 of 10
                  <span className="lp-console-lock">
                    <LockIcon size={12} /> Prize pool locked
                  </span>
                </div>
                <div className="lp-console-stats">
                  <div>
                    <b>24</b>
                    <span>joined</span>
                  </div>
                  <div>
                    <b>19</b>
                    <span>answered</span>
                  </div>
                  <div>
                    <b className="gold">&lt; 1 s</b>
                    <span>median payout</span>
                  </div>
                </div>
                <div className="lp-console-btns">
                  <span className="on">Reveal answer</span>
                  <span>Next</span>
                </div>
              </div>
              <figcaption>Illustration of the host console</figcaption>
            </figure>
          </div>
        </section>

        {/* ---------- sponsors, proof, FAQ */}
        <section className="lp-paper" aria-label="For sponsors, proof and questions">
          <div className="lp-paper-row">
            <div className="lp-paper-head">
              <p className="lp-eyebrow">For sponsors</p>
              <h2 className="lp-display">Every coin, accounted for.</h2>
            </div>
            <ol className="lp-points">
              <li>
                <span aria-hidden>i.</span>Your prize pool is locked with hold invoices before the first question.
              </li>
              <li>
                <span aria-hidden>ii.</span>Questions that pay no prizes are refunded to you.
              </li>
              <li>
                <span aria-hidden>iii.</span>Every payout is on the show's public proof page, almost always with the receipt for an invoice the player's own device created.
              </li>
            </ol>
          </div>
          <div className="lp-paper-row">
            <div className="lp-paper-head">
              <p className="lp-eyebrow">Proof it's fair</p>
              <h2 className="lp-display">Sealed before. Opened after.</h2>
              <p className="lp-paper-lede">
                The answer key's fingerprint is published before the first question and the key is revealed after the last. Anyone can check they match.
              </p>
              <a className="lp-ink-link" href={`${SAMPLE_PROOF}#how`}>
                How the proof works <span aria-hidden>→</span>
              </a>
            </div>
            <div className="lp-faq">
              <details open>
                <summary>Is this real money?</summary>
                <p>Not yet. Today's prizes are test CKB with no cash value, but every payout is a real Fiber Network payment on CKB testnet.</p>
              </details>
              <details>
                <summary>Do I need a wallet or an app?</summary>
                <p>
                  No. One is made in your browser. When you're done, cash out from <a href="/wallet">your wallet</a> to a CKB address only your browser holds
                  the key for.
                </p>
              </details>
              <details>
                <summary>Why does setup take a few minutes?</summary>
                <p>The first time, a one-way prize channel to your wallet is opened on the blockchain: one to three minutes. After that, each prize takes about a second.</p>
              </details>
              <details>
                <summary>Which phones work?</summary>
                <p>Chrome or Edge on a laptop or desktop, and Chrome on Android. Phones have passed our tests in Android's emulator and Apple's iPhone simulator; real phones are next.</p>
              </details>
            </div>
          </div>
        </section>

        {/* ---------- close */}
        <section className="lp-close" aria-labelledby="lp-close-title">
          <img className="lp-cover lp-close-bg" src="/img/bokeh.jpg" alt="" loading="lazy" />
          <h2 id="lp-close-title" className="lp-close-mark">
            Clink<i>!</i>
          </h2>
          <div className="lp-close-row">
            <Ctas onJoin={openJoin} />
            <footer className="lp-fine">
              Testnet prizes today, no cash value yet · Photos from Unsplash · <a href="/wallet">Your wallet</a> · <a href={REPO}>Source on GitHub</a>
            </footer>
          </div>
        </section>
      </main>

      <JoinDialog dialogRef={joinRef} />
    </div>
  );
}

function Ctas({ onJoin }: { onJoin: () => void }) {
  const [solo, setSolo] = useState<"" | "opening" | string>("");
  // Back from the solo round (page restored from the back/forward cache): not "Opening…" any more.
  useEffect(() => {
    const f = (e: PageTransitionEvent) => e.persisted && setSolo("");
    addEventListener("pageshow", f);
    return () => removeEventListener("pageshow", f);
  }, []);
  const trySolo = async () => {
    unlockFx();
    setSolo("opening");
    try {
      // Loaded on click only: the landing page itself stays free of app code.
      const { openSoloRoom } = await import("../player/solo");
      location.assign(`/s/${await openSoloRoom()}`);
    } catch (e) {
      setSolo((e as Error).message || "Couldn't open a solo round. Try again in a minute.");
    }
  };
  return (
    <div className="lp-cta-wrap">
      <div className="lp-ctas">
        <button type="button" className="c-btn lp-btn" onClick={onJoin}>
          Join a show <ArrowIcon size={18} />
        </button>
        <a className="c-btn ghost lp-btn lp-btn-ghost" href="/host">
          Host a show
        </a>
      </div>
      <p className="lp-solo">
        On your own?{" "}
        <button type="button" className="lp-solo-btn" onClick={trySolo} disabled={solo === "opening"}>
          {solo === "opening" ? "Opening your round…" : "Play a 3-question round alone"}
        </button>{" "}
        (about 3 minutes, test coins) or <a href={SAMPLE_PROOF}>see a finished show</a>.
      </p>
      {solo && solo !== "opening" && (
        <p className="lp-solo-err" role="alert">
          {solo}
        </p>
      )}
    </div>
  );
}

function Frame({ img, alt, kind, line, badge, gold = false }: { img: string; alt: string; kind: string; line: string; badge?: string; gold?: boolean }) {
  return (
    <figure className="lp-frame">
      <img src={`/img/${img}.jpg`} alt={alt} loading="lazy" />
      <figcaption>
        <span className="lp-frame-kind">{kind}</span>
        <span className="lp-frame-line">{line}</span>
      </figcaption>
      {badge && (
        <span className={`lp-frame-badge${gold ? " gold" : ""}`} aria-hidden>
          {badge}
        </span>
      )}
    </figure>
  );
}

function JoinDialog({ dialogRef }: { dialogRef: RefObject<HTMLDialogElement | null> }) {
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const id = parseShowId(value);
    if (!id) {
      setError("That doesn't look like a show link or code. Check the host's screen and try again.");
      return;
    }
    location.assign(`/s/${encodeURIComponent(id)}`);
  };
  return (
    <dialog
      ref={dialogRef}
      className="lp-join"
      aria-labelledby="lp-join-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      onClose={() => setError("")}
    >
      <form onSubmit={submit} noValidate>
        <h2 id="lp-join-title">Join a show</h2>
        <p>Scan the QR code on the host's big screen with your camera. Or paste the show link, or its code, here.</p>
        <label htmlFor="lp-join-input">Show link or code</label>
        <input
          id="lp-join-input"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError("");
          }}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          inputMode="url"
          aria-invalid={!!error}
          aria-describedby={error ? "lp-join-err" : undefined}
        />
        {error && (
          <p id="lp-join-err" className="lp-join-err" role="alert">
            {error}
          </p>
        )}
        <div className="lp-join-btns">
          <button type="submit" className="c-btn sm">
            Join <ArrowIcon size={18} />
          </button>
          <button type="button" className="c-btn sm ghost" onClick={() => dialogRef.current?.close()}>
            Cancel
          </button>
        </div>
        <p className="lp-join-fine">Works in Chrome or Edge on Android and desktop. iPhone Safari has passed only in Apple's simulator so far.</p>
      </form>
    </dialog>
  );
}

function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
      {on ? <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" /> : <path d="M17 9.5l5 5M22 9.5l-5 5" />}
    </svg>
  );
}
