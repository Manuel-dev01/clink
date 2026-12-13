// Bot players for tests. Each bot is a tab in headless Chrome running the REAL player app
// (fiber-js node in the page), so bots exercise the same grant → channel → invoice → payout path.
// Bots are labelled: display name "Bot-N" and "GbamBot" in the user agent (counted as "bot" in stats).
//
// Usage: npx tsx scripts/bots/bots.ts <showId> <count> [--accuracy 0.7] [--tag bots]
import puppeteer, { type Page } from "puppeteer-core";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { CHROME, APP } from "../spikes/browser.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const showId = args[0];
const count = Number(args[1] ?? 3);
const opt = (k: string, d: string) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const accuracy = Number(opt("accuracy", "0.7"));
const tag = opt("tag", "bots");
const keyFile = opt("key", ""); // optional JSON answer key for accuracy; else bots guess
if (!showId) throw new Error("usage: bots.ts <showId> <count>");

const key: number[] | null = keyFile ? JSON.parse(readFileSync(resolve(keyFile), "utf8")).questions.map((q: any) => q.answer) : null;

export async function launchBots(showId: string, count: number, tag: string) {
  const pages: Page[] = [];
  // One browser per bot keeps each wallet's IndexedDB and Web Lock separate (one wallet per profile).
  for (let i = 0; i < count; i++) {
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
    await page.evaluate((n) => localStorage.setItem("gbam-name", n), `Bot-${i + 1}`);
    await page.reload();
    await page.waitForSelector("form.join button");
    await page.click("form.join button");
    pages.push(page);
    console.log(`Bot-${i + 1} joined`);
  }
  return pages;
}

const pages = await launchBots(showId, count, tag);

// Answer every question as it appears.
const answered = new Set<string>();
setInterval(async () => {
  await Promise.all(
    pages.map(async (page, i) => {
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
        await new Promise((r) => setTimeout(r, 500 + Math.random() * 3000));
        const right = key?.[qInfo.q];
        const choice = right != null && Math.random() < accuracy ? right : Math.floor(Math.random() * qInfo.n);
        const btns = await page.$$(".choice");
        await btns[choice]?.click();
        // If the tap didn't register (overlay, re-render), try again on the next tick.
        await new Promise((r) => setTimeout(r, 1500));
        const took = await page.evaluate(() => !!document.querySelector(".choice.mine"));
        if (!took) answered.delete(id);
      } catch {
        /* page busy */
      }
    }),
  );
}, 400);

// --cashout: Bot-1 presses "Cash out" when the show ends (cooperative close from the browser node).
if (args.includes("--cashout")) {
  const done = setInterval(async () => {
    try {
      const btn = await pages[0].$("button.big");
      const label = btn ? await btn.evaluate((b) => b.textContent) : "";
      if (label === "Cash out") {
        clearInterval(done);
        await btn!.click();
        console.log("Bot-1 pressed Cash out");
      }
    } catch {
      /* busy */
    }
  }, 1000);
}

process.on("SIGINT", () => process.exit(0));
console.log(`${count} bots running for show ${showId} (accuracy ${key ? accuracy : "random"})`);
