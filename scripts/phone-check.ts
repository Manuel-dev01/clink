// One phone browser plays a full show: join, get a wallet and a channel, reload, go to the background,
// answer, get paid, cash out. The phone is driven from outside, so the page runs in the phone's own browser.
//
// Usage: npx tsx scripts/phone-check.ts <label> <ios|safari|android|cdp>
//   ios      iPhone simulator (booted, UDID in IOS_UDID) through safaridriver on WEBDRIVER (default http://127.0.0.1:4444)
//   safari   Safari on this Mac, the same way
//   android  Chrome on an adb device or emulator, its DevTools port forwarded to CDP (default http://127.0.0.1:9222)
//   cdp      any Chrome already listening on CDP
//   GBAM_APP the site. Opens a room there labelled "[test, simulated phone]"; costs it one new player's testnet CKB.
// Prints PASS or FAIL per check and the measured times; details go to .local/phone/<label>.json. Exits 1 on a FAIL, 2 when there was no browser to drive.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const APP = process.env.GBAM_APP ?? "http://127.0.0.1:5173";
const [LABEL = "phone", KIND = "cdp"] = process.argv.slice(2);
const OUT = resolve(ROOT, ".local/phone");
mkdirSync(OUT, { recursive: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const seen: Record<string, unknown> = { label: LABEL, kind: KIND, app: APP, at: new Date().toISOString() };
let fails = 0;
const check = (c: unknown, what: string) => {
  if (!c) fails++;
  console.log(c ? "PASS" : "FAIL", what);
  return !!c;
};
const note = (k: string, v: unknown) => {
  seen[k] = v;
  console.log(`  ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
};
const sh = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { timeout: 60_000, maxBuffer: 64 << 20 });

// ---------------------------------------------------------------- the phone's browser
interface Phone {
  go(url: string): Promise<void>;
  js<T>(expression: string): Promise<T>;
  hide(): Promise<void>;
  show(): Promise<void>;
  shot(name: string): void;
  close(): Promise<void>;
}

/** Makes the page believe it was hidden or shown. The browser itself keeps running it. */
const seemScript = (v: string) =>
  `Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "${v}" }); document.dispatchEvent(new Event("visibilitychange"))`;

async function webdriver(): Promise<Phone> {
  const base = process.env.WEBDRIVER ?? "http://127.0.0.1:4444";
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      signal: AbortSignal.timeout(240_000),
    });
    const j = (await r.json()) as { value: any };
    if (!r.ok || j.value?.error) throw new Error(`webdriver ${path}: ${JSON.stringify(j.value).slice(0, 400)}`);
    return j.value;
  };
  const udid = process.env.IOS_UDID ?? "";
  const ios = KIND === "ios" ? { platformName: "iOS", "safari:useSimulator": true, ...(udid ? { "safari:deviceUDID": udid } : {}) } : {};
  const s = await call("POST", "/session", { capabilities: { alwaysMatch: { browserName: "Safari", ...ios } } });
  note("browser", `${s.capabilities.browserName} ${s.capabilities.browserVersion} on ${s.capabilities.platformName}`);
  const p = `/session/${s.sessionId}`;
  return {
    go: (url) => call("POST", `${p}/url`, { url }),
    js: (e) => call("POST", `${p}/execute/sync`, { script: `return (${e});`, args: [] }),
    // Opening another app ends Safari's remote-control session, so here the page is only told it is hidden.
    hide: async () => void (KIND === "ios" && (await call("POST", `${p}/execute/sync`, { script: `${seemScript("hidden")}`, args: [] }))),
    show: async () => void (KIND === "ios" && (await call("POST", `${p}/execute/sync`, { script: `${seemScript("visible")}`, args: [] }))),
    shot: (n) => void (KIND === "ios" ? sh("xcrun", "simctl", "io", udid || "booted", "screenshot", `${OUT}/${LABEL}-${n}.png`) : sh("screencapture", "-x", `${OUT}/${LABEL}-${n}.png`)),
    close: () => call("DELETE", p),
  };
}

async function cdp(): Promise<Phone> {
  const base = process.env.CDP ?? "http://127.0.0.1:9222";
  const v = (await fetch(`${base}/json/version`).then((r) => r.json())) as { Browser: string };
  note("browser", v.Browser);
  const tabs = (await fetch(`${base}/json/list`).then((r) => r.json())) as { type: string; webSocketDebuggerUrl?: string }[];
  const tab = tabs.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
  if (!tab) throw new Error("no open tab in the phone's Chrome");
  const ws = new WebSocket(tab.webSocketDebuggerUrl!);
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = () => no(new Error("DevTools socket failed")))));
  let n = 0;
  const waiting = new Map<number, (m: any) => void>();
  ws.onmessage = (m) => {
    const d = JSON.parse(String(m.data));
    waiting.get(d.id)?.(d);
    waiting.delete(d.id);
  };
  const send = (method: string, params: object = {}) =>
    new Promise<any>((ok, no) => {
      const id = ++n;
      const t = setTimeout(() => (waiting.delete(id), no(new Error(`${method}: no answer in 60 s`))), 60_000);
      waiting.set(id, (d) => (clearTimeout(t), d.error ? no(new Error(`${method}: ${d.error.message}`)) : ok(d.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  // No real background without a phone: only tell the page it is hidden. (Page.setWebLifecycleState "active" leaves it hidden.)
  const seem = (v: string) => send("Runtime.evaluate", { expression: seemScript(v) });
  const key = (k: string) => sh("adb", "shell", "input", "keyevent", k);
  return {
    go: async (url) => void (await send("Page.navigate", { url })),
    js: async (e) => {
      const r = await send("Runtime.evaluate", { expression: e, returnByValue: true, awaitPromise: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    },
    hide: async () => void (KIND === "android" ? key("KEYCODE_HOME") : await seem("hidden")),
    show: async () => void (KIND === "android" ? sh("adb", "shell", "am", "start", "-n", "com.android.chrome/com.google.android.apps.chrome.Main") : await seem("visible")),
    shot: (f) => void (KIND === "android" && writeFileSync(`${OUT}/${LABEL}-${f}.png`, sh("adb", "exec-out", "screencap", "-p"))),
    close: async () => ws.close(),
  };
}

// ---------------------------------------------------------------- the host's side, over the public API
const api = async (path: string, key = "", body?: unknown) => {
  const r = await fetch(APP + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = (await r.json()) as any;
  if (!r.ok) throw new Error(`${path}: ${r.status} ${j.error ?? ""}`);
  return j;
};
/** Polls until f is truthy. Returns the ms it took, or -1. */
async function until(f: () => Promise<unknown>, ms: number, every = 500) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await f().catch(() => false)) return Date.now() - t;
    await sleep(every);
  }
  return -1;
}
const AT = `(() => { const q = (s) => document.querySelector(s);
  return q('[data-bot="unsupported"]') ? "unsupported" : q('[data-bot="busy"]') ? "busy" : q('[data-bot="join"]') ? "join" : q('[data-bot="end"]') ? "end"
    : q('[data-bot="question"]') ? "question" : q('[data-bot="lobby"]') ? "lobby" : q('[data-bot="setup"]') ? "setup" : "loading"; })()`;

async function play(phone: Phone, show: string, key: string, questions: { answer: number }[]) {
  const at = () => phone.js<string>(AT);
  const snap = (n: string) => {
    try {
      phone.shot(n);
    } catch (e) {
      console.log("  no screenshot:", String((e as Error).message).slice(0, 160));
    }
  };
  const proof = () => api(`/api/shows/${show}/proof`);
  const linked = () => phone.js(`!document.querySelector('[data-bot="status"]')`); // the app shows a status line while the hub can't see the wallet

  await phone.go(`${APP}/s/${show}`);
  await until(async () => /join|unsupported/.test(await at()), 120_000);
  note("userAgent", await phone.js("navigator.userAgent"));
  note("device", await phone.js(`({ cores: navigator.hardwareConcurrency, memoryGB: navigator.deviceMemory ?? null, screen: innerWidth + "x" + innerHeight, sharedArrayBuffer: typeof SharedArrayBuffer })`));
  snap("1-open");
  check(await phone.js("crossOriginIsolated"), "page is cross-origin isolated");
  if (!check((await at()) === "join", "the join form opens")) return;
  check(await phone.js(`document.visibilityState === "visible"`), "the page counts as visible (prizes wait for hidden pages)");
  check(await phone.js("document.documentElement.scrollWidth <= innerWidth"), "no sideways scroll");
  await phone.js(`(localStorage.setItem("gbam-name", "Sim ${LABEL}".slice(0, 24)), 1)`);
  await phone.go(`${APP}/s/${show}?again`);
  await until(async () => (await at()) === "join", 60_000);
  const t0 = Date.now();
  await phone.js(`(document.querySelector('[data-bot="join"] button').click(), 1)`);
  const joined = await until(async () => (await proof()).stats.joins > 0, 180_000);
  note("walletStartedMs", joined);
  if (!check(joined >= 0, "the wallet starts and joins the show")) return console.log("  page says:", (await phone.js<string>("document.body.innerText")).slice(0, 600));
  snap("2-setup");
  const ready = await until(async () => (await at()) === "lobby", 600_000, 1000);
  note("readyMs", ready >= 0 ? Date.now() - t0 : -1);
  if (!check(ready >= 0, "the prize channel opens: ready")) return console.log("  page says:", (await phone.js<string>("document.body.innerText")).slice(0, 600));
  snap("3-ready");

  await phone.go(`${APP}/s/${show}`);
  const back = await until(async () => (await at()) === "lobby", 120_000);
  note("reloadToReadyMs", back);
  check(back >= 0, "a reload keeps the wallet and the channel");
  await sleep(4000);

  await api(`/api/host/shows/${show}/start`, key, {});
  for (let q = 0; q < questions.length; q++) {
    const tapped = await until(
      () =>
        phone.js(`(() => { const b = [...document.querySelectorAll('[data-bot="choice"]')]; const c = document.querySelector('[data-bot="question"]');
          if (!c?.getAttribute("data-q")?.startsWith("${q + 1}/")) return false;
          if (b.some((x) => x.classList.contains("mine"))) return true;
          b[${questions[q].answer}]?.click(); return false; })()`),
      20_000,
      700,
    );
    check(tapped >= 0, `question ${q + 1}: the tap registers`);
    const got = await until(async () => (await proof()).stats.answers > q, 20_000);
    check(got >= 0, `question ${q + 1}: the answer reaches the server`);
    // Question 2: the player switches to another app right after answering, and comes back 20 s later.
    const away = q === 1 && KIND !== "safari";
    if (away) await phone.hide().then(() => sleep(3000));
    await api(`/api/host/shows/${show}/reveal`, key, {});
    if (away) {
      await sleep(17_000);
      await phone.show();
    }
    const paid = await until(async () => (await proof()).payouts.some((p: any) => p.q === q && p.status === "success"), 90_000);
    note(`q${q + 1}${away ? "PaidAfterReturnMs" : "PaidSeenMs"}`, paid);
    check(paid >= 0, `question ${q + 1}: paid${away ? (KIND === "android" ? " after 20 s in the background" : " after 20 s told it is in the background") : ""}`);
    if (q !== 1) snap(`4-q${q + 1}`);
    if (away) check((await until(linked, 60_000)) >= 0, "the app is connected again, no warning left");
    if (q + 1 < questions.length) await api(`/api/host/shows/${show}/next`, key, {});
  }
  await api(`/api/host/shows/${show}/end`, key, {});
  check((await until(async () => (await at()) === "end", 30_000)) >= 0, "end screen");
  await until(() => phone.js(`(() => { const b = document.querySelector('[data-bot="cashout"]'); if (!b || b.disabled) return false; b.click(); return true; })()`), 60_000);
  const closed = await until(async () => /^0x|…/.test(await phone.js<string>(`document.querySelector('[data-bot="close-tx"]')?.textContent ?? ""`)), 240_000);
  note("cashOutMs", closed);
  check(closed >= 0, "cash-out: the closing transaction shows on the phone");
  snap("5-end");
  const p = await proof();
  note("payouts", p.payouts.map((x: any) => ({ q: x.q + 1, status: x.status, latencyMs: x.latencyMs, attempts: x.attempts })));
  note("closeTx", p.channels[0]?.close_tx);
}

const set = JSON.parse(readFileSync(resolve(ROOT, "content/e2e.json"), "utf8")) as { questions: { answer: number }[] };
const phone = await (KIND === "ios" || KIND === "safari" ? webdriver() : cdp()).catch((e) => {
  console.log(`no browser to drive, nothing tested: ${String((e as Error).message).slice(0, 400)}`);
  process.exit(2);
});
let room: any;
try {
  room = await api("/api/rooms", "", { title: `[test, simulated phone] ${LABEL}`.slice(0, 80), questions: set.questions, prizeCkb: 10, questionSecs: 45, maxPlayers: 1 });
  note("show", room.show.id);
  await play(phone, room.show.id, room.hostKey, set.questions);
} catch (e) {
  check(false, `stopped: ${String((e as Error).message).slice(0, 400)}`);
} finally {
  // Never leave a test room open: its prize pool goes back to the sponsor.
  if (room) await api(`/api/host/shows/${room.show.id}/end`, room.hostKey, {}).catch(() => {});
  await phone.close().catch(() => {});
}
seen.fails = fails;
writeFileSync(`${OUT}/${LABEL}.json`, JSON.stringify(seen, null, 2));
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
