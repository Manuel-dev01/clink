// "Try it alone", like a judge: landing page → "Play a 3-question round alone" → name → Join,
// then answer whatever comes up (the page runs the show itself) and cash out.
// Usage: GBAM_APP=<site> [CHROME_PATH=...] npx tsx scripts/solo-check.ts   Exits 1 on a failure.
// Costs the site one new player's testnet CKB (grant and channel) and at most 30 CKB in prizes.
import puppeteer from "puppeteer-core";

const APP = process.env.GBAM_APP ?? "http://127.0.0.1:5173";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (ok: unknown, what: string) => (console.log(ok ? "PASS" : "FAIL", what), ok || fails++, !!ok);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-first-run"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
const t0 = Date.now();
let showId = "";
try {
  await page.goto(APP, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const btn = await page.waitForSelector("button.lp-solo-btn", { timeout: 30_000 });
  await btn!.click();
  await page.waitForFunction(() => /\/s\//.test(location.pathname) || document.querySelector(".lp-solo-err"), { timeout: 60_000 });
  const err = await page.$eval(".lp-solo-err", (e) => e.textContent).catch(() => "");
  if (!check(!err, `a solo room opens${err ? `: ${err}` : ""}`)) throw new Error("no room");
  showId = page.url().split("/s/")[1];
  console.log("  show:", showId);
  await page.waitForSelector('[data-bot="join"] input', { timeout: 60_000 });
  await page.type('[data-bot="join"] input', "Solo check");
  await page.click('[data-bot="join"] button[type="submit"], [data-bot="join"] button');
  const proof = async () => (await fetch(`${APP}/api/shows/${showId}/proof`).then((r) => r.json())) as any;
  // Answer every question as it comes: the right one for Q1 and Q3, a wrong one for Q2.
  const plan: Record<string, number> = {};
  let ended = false;
  for (let i = 0; i < 600 && !ended; i++) {
    const s = await page.evaluate(() => {
      const q = document.querySelector('[data-bot="question"]');
      return { q: q?.getAttribute("data-q") ?? "", revealed: q?.hasAttribute("data-revealed"), end: !!document.querySelector('[data-bot="end"]'), mine: !!document.querySelector(".p-choice.mine") };
    });
    if (s.end) ended = true;
    else if (s.q && !s.revealed && !s.mine && plan[s.q] == null) {
      plan[s.q] = 1;
      const n = Number(s.q.split("/")[0]) - 1;
      // the key is secret until the end: pick from the warm-up set we know
      const right = [2, 0, 1][n];
      const pick = n === 1 ? (right + 1) % 4 : right;
      await page.evaluate((k) => (document.querySelectorAll<HTMLButtonElement>('[data-bot="choice"]')[k]?.click(), 0), pick);
      console.log(`  answered ${s.q} at ${Math.round((Date.now() - t0) / 1000)} s`);
    }
    await sleep(1000);
  }
  check(ended, `the round runs itself to the end (${Math.round((Date.now() - t0) / 1000)} s)`);
  const p = await proof();
  const paid = p.payouts.filter((x: any) => x.status === "success");
  console.log("  payouts:", JSON.stringify(p.payouts.map((x: any) => ({ q: x.q + 1, status: x.status, ms: x.latencyMs }))));
  check(paid.length === 2 && p.payouts.length === 2, "both right answers paid, the wrong one not");
  check(paid.every((x: any) => x.latencyMs < 5000), "each paid within 5 s of the reveal");
  const cash = await page.waitForSelector('[data-bot="cashout"]:not([disabled])', { timeout: 60_000 }).catch(() => null);
  if (check(cash, "cash-out button")) {
    await cash!.click();
    const done = await page
      .waitForFunction(() => /^0x|…/.test(document.querySelector('[data-bot="close-tx"]')?.textContent ?? ""), { timeout: 240_000 })
      .then(() => true, () => false);
    check(done, `cash-out lands on-chain (${Math.round((Date.now() - t0) / 1000)} s from the landing page)`);
  }
} catch (e) {
  check(false, `stopped: ${(e as Error).message.slice(0, 300)}`);
} finally {
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
