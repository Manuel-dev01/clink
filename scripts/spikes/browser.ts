// Launch the locally installed Chrome (headless) with a persistent profile and open the spike page.
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
export const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
export const APP = process.env.GBAM_APP ?? "http://127.0.0.1:5173";

export async function hubAddr(port = 8227, wsPort = 8229): Promise<{ pubkey: string; addr: string }> {
  const { peerIdFromPubkey } = await import("../peer-id.ts");
  const r = await rpc("node_info", undefined, port);
  return { pubkey: r.pubkey, addr: `/ip4/127.0.0.1/tcp/${wsPort}/ws/p2p/${peerIdFromPubkey(r.pubkey)}` };
}

export async function rpc(method: string, params?: unknown, port = 8227): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${port}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: params === undefined ? [] : [params] }),
  }).then((r) => r.json());
  if (res.error) throw new Error(`${method}: ${JSON.stringify(res.error)}`);
  return res.result;
}

export async function openSpike(opts: { profile: string; slot: string; hub: string; headless?: boolean }): Promise<{ browser: Browser; page: Page }> {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: opts.headless ?? true,
    userDataDir: resolve(ROOT, ".local/chrome", opts.profile),
    args: ["--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling"],
  });
  const page = await browser.newPage();
  page.on("console", (m) => {
    const t = m.text();
    if (t.startsWith("[spike]") || m.type() === "error") console.log(`  [browser:${opts.slot}] ${t.slice(0, 400)}`);
  });
  const url = `${APP}/spike.html?slot=${encodeURIComponent(opts.slot)}&hub=${encodeURIComponent(opts.hub)}`;
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => (window as any).spike, { timeout: 60_000 });
  return { browser, page };
}

export const call = (page: Page, name: string, params?: unknown) =>
  page.evaluate((n, p) => (window as any).spike.call(n, p), name, params as any);
