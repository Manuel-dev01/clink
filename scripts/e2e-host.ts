// End to end, like a stranger: open /host, make a show by clicking, let labelled bot players join, run it,
// download the reports, check the proof page. Every check prints PASS or FAIL; exits 1 on any FAIL.
//
// Usage: npx tsx scripts/e2e-host.ts [players=3] [bot profile tag=e2e]
//   GBAM_APP     the site (default http://127.0.0.1:5173)
//   CHROME_PATH  Chrome or Chromium
//   BOTS_CMD     how to start the bots (default: npx tsx scripts/bots/bots.ts)
// Screenshots, downloads and the bots' log go to .local/e2e-host/. Uses testnet CKB of the site's hub.
import puppeteer, { type Page } from "puppeteer-core";
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { APP, CHROME } from "./spikes/browser.ts";

const ROOT = resolve(import.meta.dirname, "..");
const N = Number(process.argv[2] ?? 3),
  TAG = process.argv[3] ?? "e2e";
const OUT = resolve(ROOT, ".local/e2e-host"),
  DL = resolve(OUT, "downloads");
const SET = "content/e2e.json";
const set = JSON.parse(readFileSync(resolve(ROOT, SET), "utf8")) as { title: string; questions: { text: string; choices: string[]; answer: number }[] };
rmSync(OUT, { recursive: true, force: true });
mkdirSync(DL, { recursive: true });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (c: unknown, what: string) => {
  if (!c) fails++;
  console.log(c ? "PASS" : "FAIL", what);
};
const b = await puppeteer.launch({ executablePath: CHROME, headless: true, protocolTimeout: 120000, args: ["--no-first-run"] });
const ctx = await b.createBrowserContext();
const watchErr = (p: Page, n: string) => {
  p.on("pageerror", (e) => ok(false, `${n} page error: ${e.message}`));
  p.on("console", (m) => {
    if (m.type() === "error" && !/favicon/.test(m.text())) console.log("  console", n, m.text().slice(0, 160));
  });
};
const p = await ctx.newPage();
watchErr(p, "host");
p.setDefaultNavigationTimeout(120000);
await p.setViewport({ width: 1366, height: 850 });
const shot = async (n: string, pg = p, full = false) => {
  await pg.bringToFront();
  await pg.screenshot({ path: `${OUT}/${n}.png`, fullPage: full }).catch((e) => console.log("shot", e.message));
  if (pg.browserContext() === p.browserContext()) await p.bringToFront();
};
const text = (pg = p) => pg.evaluate(() => document.body.innerText);
const click = async (t: string, pg = p) => {
  const h = await pg.evaluateHandle(
    (t) =>
      [...document.querySelectorAll<HTMLElement>("button,a")].find((e) => e.innerText.trim().startsWith(t) && !(e as HTMLButtonElement).disabled && e.offsetParent) ??
      null,
    t,
  );
  const el = h.asElement();
  if (!el) return false;
  await (el as any).click();
  return true;
};
const until = async (f: () => Promise<unknown>, ms: number) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await f().catch(() => false)) return true;
    await wait(400);
  }
  return false;
};
const has = (re: RegExp, ms = 15000, pg = p) => until(async () => re.test(await text(pg)), ms);

await p.goto(APP);
await wait(1500);
ok(await click("Host a show"), "landing has a Host a show button");
ok(await has(/Set up the show/i), "it opens the create form, no password");
await shot("01-form");
await click("Create show");
ok(await has(/Give your show a title/), "empty title explained");
await p.type('input[name="title"]', set.title);
await click("Create show");
ok(await has(/Question 1: write the question/i), "blank question explained");
const QS = set.questions.map((q) => [q.text, q.choices, q.answer] as const);
for (let i = 0; i < QS.length; i++) {
  if (i) await click("Add a question");
  const [q, as, r] = QS[i];
  await p.type(`input[aria-label="Question ${i + 1}"]`, q);
  for (let k = 0; k < as.length; k++) await p.type(`input[aria-label="Question ${i + 1}, answer ${k + 1}"]`, as[k]);
  if (i === 0) {
    await click("Create show");
    ok(await has(/mark the right answer/i), "unmarked answer explained");
  }
  await p.click(`input[aria-label="Answer ${r + 1} is right for question ${i + 1}"]`);
}
ok(/3 ready/.test(await text()), "form says 3 ready");
ok(!/mark the right answer/i.test(await text()), "old complaint gone once fixed");
await shot("02-filled", p, true);
await p.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
await wait(2500);
ok(await has(/3 ready/), "a reload keeps the questions");
await shot("03-form-phone", p, true);
ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "form fits a phone, no sideways scroll");
await p.setViewport({ width: 1366, height: 850 });
await wait(2500);
await has(/3 ready/);
await click("Create show");
ok(await has(/Invite players/i, 60000), "room created");
const join = await p.$eval('[data-host="join-url"]', (e) => e.textContent!);
const id = join.split("/").pop()!;
console.log("room", id);
ok(!p.url().includes("key"), "host key isn't left in the address bar");
ok(await has(/Prize pool locked/i, 60000), "prize pool locks");
await shot("04-lobby", p, true);

// same room: another browser without the key, then with the host link
const c2 = await b.createBrowserContext();
const s2 = await c2.newPage();
watchErr(s2, "second");
await s2.goto(`${APP}/host?show=${id}`);
ok(await has(/You need the host link/i, 20000, s2), "a stranger can't open my controls");
await shot("05-no-key", s2);
const room = JSON.parse(await p.evaluate(() => localStorage.getItem("clink-rooms")!))[0];
const tryKey = (key: string, path = "start") =>
  p.evaluate(
    async (u, k) =>
      (await fetch(u, { method: "POST", headers: { "content-type": "application/json", ...(k ? { authorization: `Bearer ${k}` } : {}) }, body: "{}" })).status,
    `/api/host/shows/${id}/${path}`,
    key,
  );
ok((await tryKey("")) === 401 && (await tryKey("wrong")) === 401, "server refuses start without the right key");
ok(
  (await p.evaluate(async (k) => (await fetch("/api/host/shows", { headers: { authorization: `Bearer ${k}` } })).status, room.key)) === 401,
  "a room key can't list everyone's shows",
);
await s2.goto(`${APP}/host?show=${id}#key=${room.key}`);
await s2.reload();
ok(await has(/Invite players/i, 20000, s2), "the private host link works on another device");
ok(!s2.url().includes(room.key), "key removed from that address bar too");

const scr = await ctx.newPage();
watchErr(scr, "screen");
await scr.setViewport({ width: 1600, height: 900 });
await scr.goto(`${APP}/screen/${id}`);
const [cmd, ...pre] = (process.env.BOTS_CMD ?? "npx tsx scripts/bots/bots.ts").split(" ");
const botLog = createWriteStream(`${OUT}/bots.log`);
let botText = "";
const bots = spawn(cmd, [...pre, id, String(N), "--key", SET, "--accuracy", "0.8", "--tag", TAG, "--cashout-all", "--exit-on-end"], {
  cwd: ROOT,
  shell: process.platform === "win32",
});
for (const o of [bots.stdout, bots.stderr])
  o.on("data", (d) => {
    botText += d;
    botLog.write(d);
  });
const botsDone = new Promise((r) => bots.on("exit", r));
console.log("waiting for players…");
const t0 = Date.now();
ok(
  await until(async () => {
    const r = await (await fetch(`${APP}/api/shows/${id}`)).json();
    return r.show.ready >= N;
  }, 12 * 60000),
  `${N} players ready in ${Math.round((Date.now() - t0) / 1000)} s`,
);
await wait(1500);
await shot("06-lobby-full");
await shot("07-screen-lobby", scr);
await click("Start show");
ok(await has(/Question 1 of 3/i), "show starts");
await wait(2000);
await shot("08-live");
await shot("09-screen-live", scr);
for (let q = 1; q <= 3; q++) {
  if (q === 2) {
    await p.reload();
    ok(await has(/Question 2 of 3/i, 20000), "host reloads mid-show and is still in control");
  }
  await until(async () => (await (await fetch(`${APP}/api/shows/${id}`)).json()).show.phase === "locked", 30000);
  ok(await click(`Reveal Q${q}`), `Reveal Q${q}`);
  const paid = await until(async () => {
    const r = await (await fetch(`${APP}/api/shows/${id}/proof`)).json();
    const m = r.payouts.filter((x: any) => x.q === q - 1);
    if (!m.length && r.stats) return r.events?.some((e: any) => e.type === "reveal") && Date.now() - t0 > 0 && (await wait(1500), true);
    return m.every((x: any) => x.status === "success");
  }, 40000);
  ok(paid, `Q${q} winners paid`);
  await wait(1200);
  if (q === 1) {
    await shot("10-reveal");
    await shot("11-screen-reveal", scr);
  }
  ok(await click(q < 3 ? `Next: Q${q + 1}` : "Finish show"), q < 3 ? "Next question" : "Finish show");
}
ok(await has(/That's the show/i), "wrap screen");
await wait(4000);
await shot("12-wrap", p, true);
await shot("13-screen-end", scr);
const cdp = await p.createCDPSession();
await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL, browserContextId: ctx.id });
const btns = await p.evaluate(() => [...document.querySelectorAll("button,a")].map((e) => (e as HTMLElement).innerText.trim()).filter((t) => /csv|report/i.test(t)));
console.log("report buttons", btns);
for (const t of btns) {
  await click(t);
  await wait(2500);
}
for (const f of readdirSync(DL))
  console.log(
    "file",
    f,
    readFileSync(`${DL}/${f}`, "utf8")
      .split(/\r?\n/)
      .slice(0, f.endsWith("csv") ? 4 : 1)
      .map((l) => l.slice(0, 150))
      .join("\n   "),
  );
ok(readdirSync(DL).length >= btns.length && btns.length > 0, "every report downloads");
await p.goto(`${APP}/proof/${id}`);
ok(await has(/Answer key matches/i, 20000), "proof page: answer key matches");
await shot("14-proof");
const pf = await (await fetch(`${APP}/api/shows/${id}/proof`)).json();
console.log("payouts", pf.stats.correct, "correct,", JSON.stringify(pf.stats.payouts));
ok(pf.payouts.length === pf.stats.correct && pf.payouts.every((x: any) => x.status === "success"), "every right answer paid");

// a second room, ended before it starts
await p.goto(`${APP}/host`);
await has(/Set up the show/i);
await p.select("select:not([value]) >>> x, main select", "Warm-up round").catch(async () =>
  p.evaluate(() => {
    const s = [...document.querySelectorAll("main select")][0] as HTMLSelectElement;
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!;
    set.call(s, "Warm-up round");
    s.dispatchEvent(new Event("change", { bubbles: true }));
  }),
);
ok(await has(/10 ready/, 5000), "sample fills the form");
await click("Create show");
ok(await has(/Invite players/i, 60000), "second room created");
await click("End now");
await wait(700);
ok(await has(/again within 4 s/i, 3000), "End now asks to confirm");
await click("End now");
ok(await has(/That's the show/i), "room ended early");
const opts = await p.evaluate(() => [...document.querySelectorAll(".hc-pick option")].length);
ok(opts === 3, "both rooms listed in my picker");
await b.close();

// The bots cash out when the show ends, so their channels don't stay open on the hub.
console.log("waiting for cash-outs…");
await Promise.race([botsDone, wait(8 * 60000)]);
const closed = (botText.match(/close tx .* shown after/g) ?? []).length;
ok(closed === N, `${closed} of ${N} players cashed out on-chain`);
if (bots.exitCode === null) bots.kill();
console.log(fails ? `\n${fails} FAILED` : "\nALL PASSED");
process.exit(fails ? 1 : 0);
