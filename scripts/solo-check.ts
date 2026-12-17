// "Try it alone", like a judge: landing page → "Play a 3-question round alone" → name → Join,
// then answer whatever comes up (the page runs the show itself) and cash out.
// Usage: GBAM_APP=<site> [CHROME_PATH=...] [SEND_TO=ckt1... [RECOVER=1]] npx tsx scripts/solo-check.ts   Exits 1 on a failure.
// With SEND_TO, it then opens /wallet and uses "Send to another wallet" to move everything to that testnet
// address, and checks the transaction commits with an output to it.
// Costs the site one new player's testnet CKB (grant and channel) and at most 30 CKB in prizes.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const APP = process.env.GBAM_APP ?? "http://127.0.0.1:5173";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const SEND_TO = process.env.SEND_TO ?? "";
const CKB_RPC = process.env.CKB_RPC ?? "https://testnet.ckb.dev/rpc";
const RECOVER = process.env.RECOVER === "1"; // with SEND_TO: back up the key, then send from a fresh browser via "Recover"
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const check = (ok: unknown, what: string) => (console.log(ok ? "PASS" : "FAIL", what), ok || fails++, !!ok);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-first-run"] });
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 800 });
try {
  await playSolo(page, "");
  if (SEND_TO) {
    await page.goto(`${APP}/wallet`, { waitUntil: "domcontentloaded" });
    const panel = await page.waitForSelector(".p-send-input", { timeout: 300_000 }).catch(() => null);
    if (check(panel, "the wallet offers \"Send to another wallet\" after the cash-out")) {
      if (!RECOVER) await sendAll(page, "from this browser's wallet");
      else {
        // Back up the key here (password-protected file), then in a fresh browser profile with no wallet:
        // refuse a wrong password, open the file, restore it as that browser's wallet, play a second round
        // with it, and send everything on from it.
        const address = await page.$eval(".p-addr .mono", (e: Element) => e.getAttribute("title") ?? "");
        await clickText(page, '[data-bot="backup"] .c-btn', /Show my backup key/);
        await clickText(page, '[data-bot="backup"] .c-btn', /^Show it$/);
        const key = await page.waitForSelector('[data-bot="backup"] textarea', { timeout: 10_000 }).then((t) => t!.evaluate((e) => (e as HTMLTextAreaElement).value));
        check(/^0x[0-9a-f]{64}$/.test(key), "the backup panel shows a 0x key after a warning");
        await page.evaluate(() => {
          const orig = URL.createObjectURL;
          URL.createObjectURL = (b: Blob) => (((window as any).__blob = b), orig(b));
        });
        const PW = "correct horse battery";
        const pws = await page.$$('[data-bot="backup"] input[type="password"]');
        await pws[0].type("short");
        check(await page.waitForFunction(() => /at least 8 characters/.test(document.body.innerText), { timeout: 5_000 }).then(() => true, () => false), "a short password is refused");
        await pws[0].focus();
        for (let i = 0; i < 5; i++) await page.keyboard.press("Backspace");
        await pws[0].type(PW);
        await pws[1].type(PW);
        await clickText(page, '[data-bot="backup"] .c-btn', /Download backup file/);
        const fileText: string = await page
          .waitForFunction(() => ((window as any).__blob ? (window as any).__blob.text() : null), { timeout: 30_000 })
          .then((h) => h.jsonValue() as Promise<string>, () => "");
        const parsed = (() => {
          try {
            return JSON.parse(fileText);
          } catch {
            return null;
          }
        })();
        check(parsed?.kind === "clink-wallet-backup" && parsed.address === address, "the backup file is a Clink! backup for this address");
        check(!fileText.includes(key.slice(2)), "the file doesn't contain the key in plain text");
        const filePath = join(process.env.BACKUP_DIR ?? tmpdir(), `clink-backup-test-${Date.now()}.json`);
        writeFileSync(filePath, fileText);

        const fresh = await browser.createBrowserContext();
        const p2 = await fresh.newPage();
        await p2.setViewport({ width: 1280, height: 800 });
        await p2.goto(`${APP}/wallet`, { waitUntil: "domcontentloaded" });
        await p2.waitForFunction(() => /No wallet in this browser yet/.test(document.body.innerText), { timeout: 60_000 });
        await clickText(p2, ".c-btn", /Recover coins from a backup key/);
        await p2.waitForSelector('[data-bot="recover"] textarea', { timeout: 10_000 });
        await p2.type('[data-bot="recover"] textarea', "0x1234");
        check(await p2.waitForFunction(() => /64 letters and numbers/.test(document.body.innerText), { timeout: 5_000 }).then(() => true, () => false), "a malformed key is refused with a plain message");
        await p2.focus('[data-bot="recover"] textarea');
        for (let i = 0; i < 6; i++) await p2.keyboard.press("Backspace");
        const fileInput = await p2.$('[data-bot="recover"] input[type="file"]');
        await (fileInput as any).uploadFile(filePath);
        await p2.waitForSelector('[data-bot="recover"] input[type="password"]', { timeout: 10_000 });
        await p2.type('[data-bot="recover"] input[type="password"]', "wrong password");
        await clickText(p2, '[data-bot="recover"] .c-btn', /Find my coins/);
        check(await p2.waitForFunction(() => /doesn't open this backup file/.test(document.body.innerText), { timeout: 30_000 }).then(() => true, () => false), "a wrong password is refused");
        await p2.focus('[data-bot="recover"] input[type="password"]');
        for (let i = 0; i < 20; i++) await p2.keyboard.press("Backspace");
        await p2.type('[data-bot="recover"] input[type="password"]', PW);
        await clickText(p2, '[data-bot="recover"] .c-btn', /Find my coins/);
        const shown = await p2
          .waitForFunction(() => document.querySelector('[data-bot="recover"] .p-balance-meta')?.textContent ?? "", { timeout: 60_000 })
          .then((h) => h.jsonValue() as Promise<string>, () => "");
        console.log("  recovered:", shown.replace(/\s+/g, " ").slice(0, 160));
        check(shown.includes(address.slice(0, 10)) && shown.includes(address.slice(-6)), "the file and password open the same address");
        await clickText(p2, '[data-bot="restore"] .c-btn', /Use as this browser's wallet/);
        await p2.waitForSelector(".p-addr .mono", { timeout: 120_000 });
        const restored = await p2.$eval(".p-addr .mono", (e: Element) => e.getAttribute("title") ?? "");
        check(restored === address, "after restoring, this browser's wallet has the same address");
        await playSolo(p2, " with the restored wallet");
        await p2.goto(`${APP}/wallet`, { waitUntil: "domcontentloaded" });
        await p2.waitForSelector(".p-send-input", { timeout: 300_000 });
        await sendAll(p2, "from the restored wallet");
        await fresh.close();
      }
    }
  }
} catch (e) {
  check(false, `stopped: ${(e as Error).message.slice(0, 300)}`);
} finally {
  await browser.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);

async function clickText(p: any, sel: string, re: RegExp) {
  await p.waitForFunction((s: string, src: string) => [...document.querySelectorAll(s)].some((b) => new RegExp(src).test(b.textContent ?? "")), { timeout: 15_000 }, sel, re.source);
  await p.evaluate((s: string, src: string) => ([...document.querySelectorAll(s)].find((b) => new RegExp(src).test(b.textContent ?? "")) as HTMLElement)?.click(), sel, re.source);
}

async function sendAll(p: any, label: string) {
  await p.waitForSelector(".p-send-input", { timeout: 30_000 });
  await p.type(".p-send-input", SEND_TO);
  await clickText(p, ".p-send .c-btn", /^Send /);
  await clickText(p, ".p-send .c-btn", /Yes, send it/);
  const hash = await p
    .waitForFunction(() => {
      const a = [...document.querySelectorAll<HTMLAnchorElement>(".p-send a")].find((x) => x.href.includes("/transaction/"));
      const e = document.querySelector(".p-send .p-error-detail")?.textContent;
      return a ? a.href.split("/transaction/")[1] : e ? `ERR ${e}` : null;
    }, { timeout: 120_000 })
    .then((h: any) => h.jsonValue() as Promise<string>, () => "");
  if (!check(hash && !hash.startsWith("ERR"), `the send ${label} is signed and broadcast${hash ? `: ${hash.slice(0, 200)}` : ""}`)) return;
  console.log("  send tx:", hash);
  let tx: any = null;
  for (let i = 0; i < 40; i++) {
    tx = await fetch(CKB_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "get_transaction", params: [hash] }) })
      .then((r) => r.json())
      .then((j) => j.result)
      .catch(() => null);
    if (tx?.tx_status?.status === "committed") break;
    await sleep(6000);
  }
  check(tx?.tx_status?.status === "committed", `the send commits on-chain (${tx?.tx_status?.status ?? "not found"})`);
  const outs = tx?.transaction?.outputs ?? [];
  console.log("  outputs:", outs.length, outs.map((o: any) => Number(BigInt(o.capacity)) / 1e8));
  check(outs.length === 1, "one output: everything goes to the given address, nothing left behind");
}

async function playSolo(pg: any, label: string) {
  const t0 = Date.now();
  await pg.goto(APP, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const btn = await pg.waitForSelector("button.lp-solo-btn", { timeout: 30_000 });
  await btn!.click();
  await pg.waitForFunction(() => /\/s\//.test(location.pathname) || document.querySelector(".lp-solo-err"), { timeout: 60_000 });
  const err = await pg.$eval(".lp-solo-err", (e) => e.textContent).catch(() => "");
  if (!check(!err, `a solo room opens${label}${err ? `: ${err}` : ""}`)) throw new Error("no room");
  const showId = pg.url().split("/s/")[1];
  console.log("  show:", showId);
  await pg.waitForSelector('[data-bot="join"] input', { timeout: 60_000 });
  await pg.type('[data-bot="join"] input', "Solo check");
  await pg.click('[data-bot="join"] button[type="submit"], [data-bot="join"] button');
  const proof = async () => (await fetch(`${APP}/api/shows/${showId}/proof`).then((r) => r.json())) as any;
  // Answer every question as it comes: the right one for Q1 and Q3, a wrong one for Q2.
  const plan: Record<string, number> = {};
  let ended = false;
  for (let i = 0; i < 600 && !ended; i++) {
    const s = await pg.evaluate(() => {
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
      await pg.evaluate((k) => (document.querySelectorAll<HTMLButtonElement>('[data-bot="choice"]')[k]?.click(), 0), pick);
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
  const cash = await pg.waitForSelector('[data-bot="cashout"]:not([disabled])', { timeout: 60_000 }).catch(() => null);
  if (check(cash, "cash-out button")) {
    await cash!.click();
    const done = await page
      .waitForFunction(() => /^0x|…/.test(document.querySelector('[data-bot="close-tx"]')?.textContent ?? ""), { timeout: 240_000 })
      .then(() => true, () => false);
    check(done, `cash-out lands on-chain (${Math.round((Date.now() - t0) / 1000)} s from the landing page)`);
  }
}
