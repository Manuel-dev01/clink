// Bot players for tests. Each bot is a tab in headless Chrome running the REAL player app
// (fiber-js node in the page), so bots exercise the same grant → channel → invoice → payout path.
// Bots have ordinary first names on screen. They stay labelled as bots by "ClinkBot" in the user agent:
// the stats count them as "bot" and the proof page says how many players were test bots.
//
// Usage: npx tsx scripts/bots/bots.ts <showId> <count> [--accuracy 0.7] [--tag bots] [--key file.json] [--offset 0]
//
// Robustness scenarios (all act on the first bot; times are logged as "[scenario] ..." lines):
//   --cashout            the first bot presses "Cash out" on the end screen
//   --cashout-all        every bot does (one after another), so no channel stays open on the hub
//   --wallet-cashout     after the show, the first bot opens /wallet and cashes out from there
//   --reload-at lobby|N  the first bot reloads its page in the lobby, or right after answering question N (1-based);
//                        logs the time until it is back in the show (no Join click: auto-rejoin)
//   --kill-at N[:reveal] the first bot's browser is killed after answering question N, or as soon as Q N's reveal
//                        shows (a payout may be in flight)
//   --return-after S     with --kill-at: relaunch the first bot (same profile, same wallet) S seconds later
//   --hide-at N:S        the first bot's page reports itself hidden right after answering Q N, for S seconds
//   --dup-tab            open a second tab of the first bot's profile; check it shows the "another tab" message
//   --exit-on-end        close every browser and exit 60 s after the show ends (or after the cash-out)
//
// Load tests: --shared runs every bot in ONE Chrome, each in its own browser context (separate storage,
// so a separate wallet), to save the per-browser memory. Wallets then live only as long as the run:
// close their channels before stopping it. Not for --kill-at / --dup-tab.
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { resolve } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { CHROME, APP } from "../spikes/browser.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const showId = args[0];
const count = Number(args[1] ?? 3);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const flag = (k: string) => args.includes(`--${k}`);
const accuracy = Number(opt("accuracy", "0.7"));
const tag = opt("tag", "bots");
const offset = Number(opt("offset", "0")); // bot N uses profile <tag>-<N-1+offset>
const keyFile = opt("key", ""); // optional JSON answer key for accuracy; else bots guess
// Display names, in order of profile number; after the list they repeat with a number ("Ada 2").
const NAMES = "Ada Kofi Mei Luca Zainab Noah Priya Mateo Ines Tunde Yuki Clara Omar Elif Jonas Amara Ravi Sofia Emeka Hana Leo Nadia Diego Freya Kwame Lina Arjun Marta Seun Theo".split(" ");
function nameOf(i: number) {
  const n = i + offset;
  const round = Math.floor(n / NAMES.length);
  return NAMES[n % NAMES.length] + (round ? ` ${round + 1}` : "");
}
if (!showId) throw new Error("usage: bots.ts <showId> <count>");

const key: number[] | null = keyFile ? JSON.parse(readFileSync(resolve(keyFile), "utf8")).questions.map((q: any) => q.answer) : null;
const t0 = Date.now();
const log = (s: string) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
const scenario = (s: string) => log(`[scenario] ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const browsers: (Browser | null)[] = [];
const pages: (Page | null)[] = [];
const pidFile = resolve(ROOT, ".local", `bots-${tag}.pids`);
function savePids() {
  mkdirSync(resolve(ROOT, ".local"), { recursive: true });
  writeFileSync(pidFile, browsers.map((b) => b?.process()?.pid ?? "").join("\n") + "\n" + process.pid + "\n");
}

/** Where the page is: the join form, a show card, or an error/busy card. */
async function where(page: Page) {
  return page.evaluate(() => {
    // The player app marks its screens with data-bot hooks (stable across restyles).
    if (document.querySelector('[data-bot="join"]')) return "join";
    if (document.querySelector('[data-bot="busy"]')) return "busy";
    if (document.querySelector('[data-bot="unsupported"]')) return "unsupported";
    const q = document.querySelector('[data-bot="question"]')?.getAttribute("data-q");
    if (q) return `question:Question ${q}`;
    if (document.querySelector('[data-bot="lobby"]')) return "lobby-ready";
    const setup = document.querySelector('[data-bot="setup"]');
    // Before the server's state arrives the setup screen has no show yet (data-pre).
    if (setup) return setup.hasAttribute("data-pre") ? "pre" : "lobby";
    if (document.querySelector('[data-bot="end"]')) return "ended";
    return "loading";
  });
}

let wsHook: (bot: number, data: string) => void = () => {};
// Log what the server says about each bot's hub link (hub_peer), on change.
const lastHubPeer = new Map<number, string>();
function logHubPeer(bot: number, data: string) {
  if (!data.startsWith('{"t":"hub_peer"')) return;
  const v = String(JSON.parse(data).connected);
  if (lastHubPeer.get(bot) === v) return;
  lastHubPeer.set(bot, v);
  scenario(`${nameOf(bot)} server says hub sees its node: ${v}`);
}

const chromeArgs = ["--no-first-run", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", ...(process.env.CHROME_ARGS?.split(" ") ?? [])];
let sharedBrowser: Browser | null = null;

async function launchOne(i: number, opts: { join: boolean }) {
  let browser: Browser;
  let page: Page;
  if (flag("shared")) {
    sharedBrowser ??= await puppeteer.launch({ executablePath: CHROME, headless: true, args: chromeArgs });
    browser = sharedBrowser;
    page = await (await browser.createBrowserContext()).newPage();
  } else {
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
      userDataDir: resolve(ROOT, ".local/chrome", `${tag}-${i + offset}`),
      args: chromeArgs,
    });
    page = (await browser.pages())[0] ?? (await browser.newPage());
  }
  await page.setUserAgent((await browser.userAgent()) + " ClinkBot");
  page.setDefaultNavigationTimeout(120_000); // a loaded laptop can take >30 s to load many bots' pages
  page.on("console", (m) => {
    if (m.type() === "error" && !/404|favicon/.test(m.text())) console.log(`  [${nameOf(i)}] ${m.text().slice(0, 200)}`);
  });
  // See the show's WebSocket messages as they arrive (faster than polling the DOM).
  await page.exposeFunction("__botWs", (data: string) => {
    logHubPeer(i, data);
    wsHook(i, data);
  });
  await page.evaluateOnNewDocument(() => {
    const WS = window.WebSocket;
    window.WebSocket = class extends WS {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        this.addEventListener("message", (e) => (window as any).__botWs?.(String(e.data)));
      }
    } as typeof WebSocket;
  });
  await page.goto(`${APP}/s/${showId}`);
  if (opts.join) {
    await page.evaluate((n) => localStorage.setItem("gbam-name", n), nameOf(i));
    await page.reload();
    // A profile that already joined this show rejoins by itself: no form.
    for (let k = 0; k < 100; k++) {
      const at = await where(page).catch(() => "loading");
      if (at === "join") {
        await page.click('[data-bot="join"] button');
        break;
      }
      if (at !== "loading" && at !== "pre") break;
      await sleep(200);
    }
  }
  browsers[i] = browser;
  pages[i] = page;
  savePids();
  return page;
}

/** Wait until the page is back in the show (a question, the lobby or the end screen); returns ms. */
async function backInShow(page: Page, startedAt: number, want?: RegExp, limitMs = 120_000) {
  let sawJoin = false;
  for (;;) {
    const at = await where(page).catch(() => "loading");
    if (at === "join") sawJoin = true;
    if (at !== "loading" && at !== "join" && at !== "pre" && (!want || want.test(at))) return { ms: Date.now() - startedAt, at, sawJoin };
    if (Date.now() - startedAt > limitMs) return { ms: -1, at, sawJoin };
    await sleep(100);
  }
}

for (let i = 0; i < count; i++) {
  await launchOne(i, { join: true });
  log(`${nameOf(i)} joined`);
}

// ---------------------------------------------------------------- answering
const answered = new Set<string>();
const answeredAt = new Map<string, number>();
let frozen = false; // scenario code owns the first bot's page
setInterval(async () => {
  await Promise.all(
    pages.map(async (page, i) => {
      if (!page || (i === 0 && frozen)) return;
      try {
        const qInfo = await page.evaluate(() => {
          const head = document.querySelector('[data-bot="question"]')?.getAttribute("data-q") ?? "";
          const m = head.match(/^(\d+)\//);
          const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-bot="choice"]')];
          return { q: m ? Number(m[1]) - 1 : -1, n: buttons.length, enabled: buttons.some((b) => !b.disabled) };
        });
        if (qInfo.q < 0 || !qInfo.enabled) return;
        const id = `${i}:${qInfo.q}`;
        if (answered.has(id)) return;
        answered.add(id);
        await sleep(500 + Math.random() * 3000);
        const right = key?.[qInfo.q];
        const choice = right != null && Math.random() < accuracy ? right : Math.floor(Math.random() * qInfo.n);
        const btns = await page.$$('[data-bot="choice"]');
        await btns[choice]?.click();
        // If the tap didn't register (overlay, re-render), try again on the next tick.
        await sleep(1500);
        const took = await page.evaluate(() => !!document.querySelector('[data-bot="choice"].mine'));
        if (!took) answered.delete(id);
        else answeredAt.set(id, Date.now());
      } catch {
        /* page busy */
      }
    }),
  );
}, 400);

// Log every change of each bot's status lines (hub link, show connection) with a timestamp.
const lastStatus = new Map<number, string>();
setInterval(async () => {
  await Promise.all(
    pages.map(async (page, i) => {
      if (!page) return;
      const st = await page
        .evaluate(() => [...document.querySelectorAll('[data-bot="status"]')].map((e) => e.textContent).join(" | "))
        .catch(() => null);
      if (st == null || st === (lastStatus.get(i) ?? "")) return;
      lastStatus.set(i, st);
      scenario(`${nameOf(i)} status line: ${st ? JSON.stringify(st) : "(none)"}`);
    }),
  );
}, 250);

// ---------------------------------------------------------------- scenarios (the first bot)
const reloadAt = opt("reload-at", "");
const killAt = opt("kill-at", "");
const returnAfter = Number(opt("return-after", "0"));

async function payoutLine(page: Page) {
  return page.evaluate(() => document.querySelector('[data-bot="result"]')?.getAttribute("data-result") ?? "").catch(() => "");
}

if (reloadAt) {
  let done = false;
  const id = setInterval(async () => {
    const page = pages[0];
    if (done || !page) return;
    const at = await where(page).catch(() => "loading");
    const trigger = reloadAt === "lobby" ? at === "lobby-ready" : answeredAt.has(`0:${Number(reloadAt) - 1}`) && at.startsWith(`question:Question ${reloadAt}/`);
    if (!trigger) return;
    done = true;
    clearInterval(id);
    frozen = true;
    const before = await page.evaluate(() => document.querySelector('[data-bot="choice"].mine .p-choice-t')?.textContent ?? null).catch(() => null);
    const s = Date.now();
    await page.reload();
    const r = await backInShow(page, s, reloadAt === "lobby" ? /^lobby/ : /^(question|ended)/);
    const after = await page.evaluate(() => document.querySelector('[data-bot="choice"].mine .p-choice-t')?.textContent ?? null).catch(() => null);
    scenario(`reload at ${reloadAt}: back in show after ${r.ms} ms (${r.at}); join form shown: ${r.sawJoin}; answer before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    // Lobby: also time until the wallet is ready again.
    if (reloadAt === "lobby") {
      const r2 = await backInShow(page, s, /^lobby-ready/);
      scenario(`reload at lobby: "You're ready" again after ${r2.ms} ms`);
    }
    frozen = false;
  }, 300);
}

if (killAt) {
  // N: after answering Q N (offline at the reveal). N:reveal: when the reveal shows on screen.
  // N:ws-reveal: the instant the reveal message reaches the tab (the hub's payment to it is starting).
  const [nStr, when] = killAt.split(":");
  const n = Number(nStr);
  let done = false;
  const kill = async (how: string) => {
    if (done) return;
    done = true;
    clearInterval(id);
    const b = browsers[0]!;
    const pid = b.process()?.pid;
    b.process()?.kill("SIGKILL");
    const page = pages[0];
    pages[0] = null;
    browsers[0] = null;
    const line = how === "ws-reveal" ? "(killed before reading the screen)" : await payoutLine(page!);
    scenario(`killed ${nameOf(0)} (pid ${pid}) at Q${n} ${how}; its result line was ${JSON.stringify(line)}`);
    if (returnAfter > 0) void comeBack();
  };
  if (when === "ws-reveal")
    wsHook = (bot, data) => {
      if (bot !== 0 || done || !data.startsWith('{"t":"reveal"')) return;
      if (JSON.parse(data).q === n - 1) void kill("ws-reveal");
    };
  const id = setInterval(async () => {
    const page = pages[0];
    if (done || !page || when === "ws-reveal") return;
    const at = await where(page).catch(() => "loading");
    if (!at.startsWith(`question:Question ${n}/`)) return;
    if (!answeredAt.has(`0:${n - 1}`)) return;
    if (when === "reveal") {
      const revealed = await page.evaluate(() => !!document.querySelector('[data-bot="question"][data-revealed]')).catch(() => false);
      if (!revealed) return;
    }
    void kill(when === "reveal" ? "reveal" : "after answering");
  }, 300);
  async function comeBack() {
    {
      await sleep(returnAfter * 1000);
      const s = Date.now();
      const page2 = await launchOne(0, { join: false });
      const r = await backInShow(page2, s);
      scenario(`${nameOf(0)} relaunched after ${returnAfter} s: back in show after ${r.ms} ms (${r.at}); join form shown: ${r.sawJoin}`);
      // Follow the payout for the question it was killed on.
      const watchQ = n - 1;
      let last = "";
      for (let k = 0; k < 600; k++) {
        const st = await page2
          .evaluate(() => ({
            at: document.querySelector('[data-bot="question"]')?.getAttribute("data-q") ?? "",
            line: document.querySelector('[data-bot="result"]')?.getAttribute("data-result") ?? "",
            ended: !!document.querySelector('[data-bot="end"]'),
            won: document.querySelector('[data-bot="won"]')?.textContent ?? "",
          }))
          .catch(() => null);
        if (st) {
          const s2 = st.ended ? `ended: ${st.won}` : `${st.at}: ${st.line}`;
          if (s2 !== last) scenario(`${nameOf(0)} after return (watching Q${watchQ + 1}): ${s2}`);
          last = s2;
          if (st.ended) break;
        }
        await sleep(1000);
      }
    }
  }
}

const hideAt = opt("hide-at", "");
if (hideAt) {
  const [n, secs] = hideAt.split(":").map(Number);
  // A string, not a function: tsx would wrap the getters in a __name() helper the page doesn't have.
  const setHidden = (page: Page, h: boolean) =>
    page.evaluate(`
      Object.defineProperty(document, "visibilityState", { configurable: true, get: function () { return ${h ? '"hidden"' : '"visible"'}; } });
      Object.defineProperty(document, "hidden", { configurable: true, get: function () { return ${h}; } });
      document.dispatchEvent(new Event("visibilitychange"));
    `);
  const id = setInterval(async () => {
    const page = pages[0];
    if (!page || !answeredAt.has(`0:${n - 1}`)) return;
    clearInterval(id);
    await setHidden(page, true);
    scenario(`${nameOf(0)} page hidden after answering Q${n}, for ${secs} s`);
    await sleep(secs * 1000);
    await setHidden(page, false);
    const s = Date.now();
    scenario(`${nameOf(0)} page visible again; result line ${JSON.stringify(await payoutLine(page))}`);
    for (let k = 0; k < 120; k++) {
      const line = await payoutLine(page);
      if (/\+\d/.test(line)) return scenario(`${nameOf(0)} Q${n} paid ${Date.now() - s} ms after the page came back: ${JSON.stringify(line)}`);
      await sleep(250);
    }
    scenario(`${nameOf(0)} Q${n}: no payout line 30 s after the page came back`);
  }, 300);
}

if (flag("dup-tab")) {
  (async () => {
    await sleep(8000);
    const b = browsers[0]!;
    const dup = await b.newPage();
    const s = Date.now();
    await dup.goto(`${APP}/s/${showId}`);
    let at = "loading";
    for (let k = 0; k < 100 && (at === "loading" || at === "join"); k++) {
      await sleep(100);
      at = await where(dup).catch(() => "loading");
    }
    const text = await dup.evaluate(() => document.querySelector("main")?.textContent ?? "");
    const firstStill = pages[0] ? await where(pages[0]) : "gone";
    scenario(`duplicate tab: shows "${at}" after ${Date.now() - s} ms: ${JSON.stringify(text.slice(0, 160))}; first tab is at "${firstStill}"`);
    await sleep(5000);
    const at2 = await where(dup).catch(() => "?");
    scenario(`duplicate tab 5 s later: "${at2}" (must still be busy while the first tab is open); closing it`);
    await dup.close();
  })();
}

// --cashout: the first bot presses "Cash out" when the show ends (cooperative close from the browser node).
let cashDone = !flag("cashout") && !flag("cashout-all") && !flag("wallet-cashout");
async function pressCashOut(page: Page, where_: string, who = nameOf(0)) {
  for (let k = 0; k < 120; k++) {
    const btn = await page.$('[data-bot="cashout"]');
    const enabled = btn ? await btn.evaluate((b) => !(b as HTMLButtonElement).disabled) : false;
    if (enabled) {
      const s = Date.now();
      await btn!.click();
      scenario(`${who} pressed Cash out on ${where_}`);
      for (let j = 0; j < 150; j++) {
        const tx = await page.evaluate(() => document.querySelector('[data-bot="close-tx"]')?.textContent ?? null).catch(() => null);
        const err = await page.evaluate(() => document.querySelector('[data-bot="cash-err"]')?.textContent ?? null).catch(() => null);
        if (tx) return scenario(`cash-out on ${where_}: close tx ${tx} shown after ${Date.now() - s} ms`);
        if (err) return scenario(`cash-out on ${where_} failed: ${err}`);
        await sleep(1000);
      }
      return scenario(`cash-out on ${where_}: no close tx after 150 s`);
    }
    await sleep(1000);
  }
  scenario(`cash-out on ${where_}: no Cash out button found`);
}
let ended = false;
const endWatch = setInterval(async () => {
  try {
    const page = pages[0];
    if (!page || ended) return;
    if ((await where(page)) !== "ended") return;
    ended = true;
    clearInterval(endWatch);
    const summary = await page.evaluate(() => document.querySelector('[data-bot="end"]')?.textContent ?? "");
    scenario(`${nameOf(0)} end screen: ${summary.slice(0, 400)}`);
    if (flag("cashout")) await pressCashOut(page, "the end screen");
    if (flag("cashout-all"))
      for (const [i, pg] of pages.entries()) {
        if (!pg) continue;
        await pg.bringToFront().catch(() => {});
        await pressCashOut(pg, "the end screen", nameOf(i));
      }
    if (flag("wallet-cashout")) {
      const s = Date.now();
      await page.goto(`${APP}/wallet`);
      for (let k = 0; k < 600; k++) {
        const ok = await page.evaluate(() => !!document.querySelector('[data-bot="wallet"]')).catch(() => false);
        if (ok) break;
        await sleep(100);
      }
      await sleep(5000); // let the channel read and the hub link settle
      const kv = await page.evaluate(() => document.querySelector('[data-bot="wallet"]')?.textContent ?? "");
      scenario(`/wallet up after ${Date.now() - s} ms: ${kv.replace(/copy|explorer/g, "").slice(0, 300)}`);
      await pressCashOut(page, "/wallet");
      await sleep(20_000);
      const kv2 = await page.evaluate(() => document.querySelector('[data-bot="wallet"]')?.textContent ?? "");
      scenario(`/wallet after cash-out: ${kv2.replace(/copy|explorer/g, "").slice(0, 300)}`);
    }
    cashDone = true;
  } catch (e) {
    // Before the end screen this is just a busy page; after it, say why the cash-out step stopped
    // (on the VPS regression run it died silently and the first bot never pressed Cash out).
    if (ended) {
      scenario(`end-of-show step failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
      cashDone = true;
    }
  }
}, 1000);

async function closeAll() {
  for (const b of new Set(browsers)) await b?.close().catch(() => b?.process()?.kill("SIGKILL"));
}
if (flag("exit-on-end")) {
  const id = setInterval(async () => {
    if (!ended || !cashDone) return;
    clearInterval(id);
    await sleep(60_000);
    log("exit-on-end: closing browsers");
    await closeAll();
    process.exit(0);
  }, 1000);
}

process.on("SIGINT", async () => {
  await closeAll();
  process.exit(0);
});
log(`${count} bots running for show ${showId} (accuracy ${key ? accuracy : "random"})`);
