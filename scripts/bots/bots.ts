// Bot players for tests. Each bot is a tab in headless Chrome running the REAL player app
// (fiber-js node in the page), so bots exercise the same grant → channel → invoice → payout path.
// Bots are labelled: display name "Bot-N" and "GbamBot" in the user agent (counted as "bot" in stats).
//
// Usage: npx tsx scripts/bots/bots.ts <showId> <count> [--accuracy 0.7] [--tag bots] [--key file.json]
//
// Robustness scenarios (all act on Bot-1; times are logged as "[scenario] ..." lines):
//   --cashout            Bot-1 presses "Cash out" on the end screen
//   --wallet-cashout     after the show, Bot-1 opens /wallet and cashes out from there
//   --reload-at lobby|N  Bot-1 reloads its page in the lobby, or right after answering question N (1-based);
//                        logs the time until it is back in the show (no Join click: auto-rejoin)
//   --kill-at N[:reveal] Bot-1's browser is killed after answering question N, or as soon as Q N's reveal
//                        shows (a payout may be in flight)
//   --return-after S     with --kill-at: relaunch Bot-1 (same profile, same wallet) S seconds later
//   --dup-tab            open a second tab of Bot-1's profile; check it shows the "another tab" message
//   --exit-on-end        close every browser and exit 60 s after the show ends (or after the cash-out)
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
const keyFile = opt("key", ""); // optional JSON answer key for accuracy; else bots guess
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
    if (document.querySelector("form.join")) return "join";
    if (document.querySelector(".busy-tab")) return "busy";
    if (document.querySelector(".unsupported")) return "unsupported";
    const q = document.querySelector(".question .qhead span")?.textContent;
    if (q) return `question:${q}`;
    if (document.querySelector(".stepper")) return document.querySelector(".ok-line") ? "lobby-ready" : "lobby";
    if (/That's the show/.test(document.body.innerText)) return "ended";
    return "loading";
  });
}

async function launchOne(i: number, opts: { join: boolean }) {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    userDataDir: resolve(ROOT, ".local/chrome", `${tag}-${i}`),
    args: ["--no-first-run", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
  });
  const page = (await browser.pages())[0] ?? (await browser.newPage());
  await page.setUserAgent((await browser.userAgent()) + " GbamBot");
  page.on("console", (m) => {
    if (m.type() === "error" && !/404|favicon/.test(m.text())) console.log(`  [Bot-${i + 1}] ${m.text().slice(0, 200)}`);
  });
  await page.goto(`${APP}/s/${showId}`);
  if (opts.join) {
    await page.evaluate((n) => localStorage.setItem("gbam-name", n), `Bot-${i + 1}`);
    await page.reload();
    // A profile that already joined this show rejoins by itself: no form.
    for (let k = 0; k < 100; k++) {
      const at = await where(page).catch(() => "loading");
      if (at === "join") {
        await page.click("form.join button");
        break;
      }
      if (at !== "loading") break;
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
    if (at !== "loading" && at !== "join" && (!want || want.test(at))) return { ms: Date.now() - startedAt, at, sawJoin };
    if (Date.now() - startedAt > limitMs) return { ms: -1, at, sawJoin };
    await sleep(100);
  }
}

for (let i = 0; i < count; i++) {
  await launchOne(i, { join: true });
  log(`Bot-${i + 1} joined`);
}

// ---------------------------------------------------------------- answering
const answered = new Set<string>();
const answeredAt = new Map<string, number>();
let frozen = false; // scenario code owns Bot-1's page
setInterval(async () => {
  await Promise.all(
    pages.map(async (page, i) => {
      if (!page || (i === 0 && frozen)) return;
      try {
        const qInfo = await page.evaluate(() => {
          const head = document.querySelector(".question .qhead span")?.textContent ?? "";
          const m = head.match(/Question (\d+)/);
          const buttons = [...document.querySelectorAll<HTMLButtonElement>(".choice")];
          return { q: m ? Number(m[1]) - 1 : -1, n: buttons.length, enabled: buttons.some((b) => !b.disabled) };
        });
        if (qInfo.q < 0 || !qInfo.enabled) return;
        const id = `${i}:${qInfo.q}`;
        if (answered.has(id)) return;
        answered.add(id);
        await sleep(500 + Math.random() * 3000);
        const right = key?.[qInfo.q];
        const choice = right != null && Math.random() < accuracy ? right : Math.floor(Math.random() * qInfo.n);
        const btns = await page.$$(".choice");
        await btns[choice]?.click();
        // If the tap didn't register (overlay, re-render), try again on the next tick.
        await sleep(1500);
        const took = await page.evaluate(() => !!document.querySelector(".choice.mine"));
        if (!took) answered.delete(id);
        else answeredAt.set(id, Date.now());
      } catch {
        /* page busy */
      }
    }),
  );
}, 400);

// ---------------------------------------------------------------- scenarios (Bot-1)
const reloadAt = opt("reload-at", "");
const killAt = opt("kill-at", "");
const returnAfter = Number(opt("return-after", "0"));

async function payoutLine(page: Page) {
  return page.evaluate(() => document.querySelector(".result")?.textContent ?? "").catch(() => "");
}

if (reloadAt) {
  let done = false;
  const id = setInterval(async () => {
    const page = pages[0];
    if (done || !page) return;
    const at = await where(page).catch(() => "loading");
    const trigger = reloadAt === "lobby" ? at.startsWith("lobby") : answeredAt.has(`0:${Number(reloadAt) - 1}`) && at.startsWith(`question:Question ${reloadAt}/`);
    if (!trigger) return;
    done = true;
    clearInterval(id);
    frozen = true;
    const before = await page.evaluate(() => document.querySelector(".choice.mine span")?.textContent ?? null).catch(() => null);
    const s = Date.now();
    await page.reload();
    const r = await backInShow(page, s, reloadAt === "lobby" ? /^lobby/ : /^(question|ended)/);
    const after = await page.evaluate(() => document.querySelector(".choice.mine span")?.textContent ?? null).catch(() => null);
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
  const [nStr, when] = killAt.split(":");
  const n = Number(nStr);
  let done = false;
  const id = setInterval(async () => {
    const page = pages[0];
    if (done || !page) return;
    const at = await where(page).catch(() => "loading");
    if (!at.startsWith(`question:Question ${n}/`)) return;
    if (!answeredAt.has(`0:${n - 1}`)) return;
    if (when === "reveal") {
      const revealed = await page.evaluate(() => !!document.querySelector(".choice.right")).catch(() => false);
      if (!revealed) return;
    }
    done = true;
    clearInterval(id);
    const line = await payoutLine(page);
    const b = browsers[0]!;
    const pid = b.process()?.pid;
    pages[0] = null;
    browsers[0] = null;
    b.process()?.kill("SIGKILL");
    scenario(`killed Bot-1 (pid ${pid}) at Q${n}${when ? ` ${when}` : " after answering"}; its result line was ${JSON.stringify(line)}`);
    if (returnAfter > 0) {
      await sleep(returnAfter * 1000);
      const s = Date.now();
      const page2 = await launchOne(0, { join: false });
      const r = await backInShow(page2, s);
      scenario(`Bot-1 relaunched after ${returnAfter} s: back in show after ${r.ms} ms (${r.at}); join form shown: ${r.sawJoin}`);
      // Follow the payout for the question it was killed on.
      const watchQ = n - 1;
      let last = "";
      for (let k = 0; k < 600; k++) {
        const st = await page2
          .evaluate(() => ({ at: document.querySelector(".question .qhead span")?.textContent ?? "", line: document.querySelector(".result")?.textContent ?? "", ended: /That's the show/.test(document.body.innerText), won: document.querySelector(".won")?.textContent ?? "" }))
          .catch(() => null);
        if (st) {
          const s2 = st.ended ? `ended: ${st.won}` : `${st.at}: ${st.line}`;
          if (s2 !== last) scenario(`Bot-1 after return (watching Q${watchQ + 1}): ${s2}`);
          last = s2;
          if (st.ended) break;
        }
        await sleep(1000);
      }
    }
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

// --cashout: Bot-1 presses "Cash out" when the show ends (cooperative close from the browser node).
let cashDone = !flag("cashout") && !flag("wallet-cashout");
async function pressCashOut(page: Page, where_: string) {
  for (let k = 0; k < 120; k++) {
    const btn = await page.$("button.big");
    const label = btn ? await btn.evaluate((b) => (b.disabled ? "disabled" : b.textContent)) : "";
    if (label === "Cash out") {
      const s = Date.now();
      await btn!.click();
      scenario(`Bot-1 pressed Cash out on ${where_}`);
      for (let j = 0; j < 150; j++) {
        const tx = await page.evaluate(() => document.querySelector(".cashed a")?.textContent ?? null).catch(() => null);
        const err = await page.evaluate(() => document.querySelector(".cashout .err")?.textContent ?? null).catch(() => null);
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
    const summary = await page.evaluate(() => [...document.querySelectorAll(".card.center p")].map((p) => p.textContent).join(" | "));
    scenario(`Bot-1 end screen: ${summary.slice(0, 400)}`);
    if (flag("cashout")) await pressCashOut(page, "the end screen");
    if (flag("wallet-cashout")) {
      const s = Date.now();
      await page.goto(`${APP}/wallet`);
      for (let k = 0; k < 600; k++) {
        const ok = await page.evaluate(() => !!document.querySelector(".kv")).catch(() => false);
        if (ok) break;
        await sleep(100);
      }
      await sleep(5000); // let the channel read and the hub link settle
      const kv = await page.evaluate(() => document.querySelector(".kv")?.textContent ?? "");
      scenario(`/wallet up after ${Date.now() - s} ms: ${kv.replace(/copy|explorer/g, "").slice(0, 300)}`);
      await pressCashOut(page, "/wallet");
      await sleep(20_000);
      const kv2 = await page.evaluate(() => document.querySelector(".kv")?.textContent ?? "");
      scenario(`/wallet after cash-out: ${kv2.replace(/copy|explorer/g, "").slice(0, 300)}`);
    }
    cashDone = true;
  } catch {
    /* busy */
  }
}, 1000);

async function closeAll() {
  for (const b of browsers) await b?.close().catch(() => b?.process()?.kill("SIGKILL"));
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
