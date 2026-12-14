// End-to-end show against the local stack, driven through the host API.
// Players are the bots started separately (scripts/bots/bots.ts) or real people.
// Usage: npx tsx scripts/e2e-show.ts create <questionsFile> <nQuestions> [secs]   → prints showId
//        npx tsx scripts/e2e-show.ts run <showId> <expectedPlayers> [pauseAfterRevealMs]
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const API = process.env.GBAM_API ?? "http://127.0.0.1:8787";
const TOKEN = readFileSync(resolve(ROOT, "server/.env"), "utf8").match(/HOST_TOKEN=(\S+)/)![1];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const h = { "content-type": "application/json", authorization: `Bearer ${TOKEN}` };
const post = (p: string, b: unknown = {}) => fetch(API + p, { method: "POST", headers: h, body: JSON.stringify(b) }).then((r) => r.json());
const get = (p: string) => fetch(API + p, { headers: h }).then((r) => r.json());

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === "create") {
  const set = JSON.parse(readFileSync(resolve(a), "utf8"));
  const r = await post("/api/host/shows", { title: `[test, bots] ${set.title}`, questions: set.questions.slice(0, Number(b)), prizeCkb: set.prizeCkb, questionSecs: Number(c ?? 12), maxPlayers: 50 });
  console.log(r.show.id);
} else if (cmd === "run") {
  const id = a;
  const want = Number(b);
  const t0 = Date.now();
  for (;;) {
    const st = await get(`/api/host/shows/${id}/stats`);
    const ready = st.stages.ready ?? 0;
    console.log(`+${Math.round((Date.now() - t0) / 1000)}s joined ${st.joins} ready ${ready} stages ${JSON.stringify(st.stages)}`);
    if (ready >= want) break;
    if (Date.now() - t0 > 20 * 60_000) throw new Error("players not ready after 20 min");
    await sleep(5000);
  }
  let s = await post(`/api/host/shows/${id}/start`);
  while (s.show.status === "running") {
    const q = s.show.currentQ;
    await sleep(s.show.deadline - Date.now() + 500);
    s = await post(`/api/host/shows/${id}/reveal`);
    console.log(`Q${q + 1} revealed: answer ${s.reveal.answer}, split ${s.reveal.counts}`);
    for (let i = 0; i < 120; i++) {
      const proof = await get(`/api/shows/${id}/proof`);
      const mine = proof.payouts.filter((p: any) => p.q === q);
      if (mine.every((p: any) => ["success", "abandoned", "unknown"].includes(p.status))) {
        console.log(`  payouts: ${mine.map((p: any) => `${p.status}${p.latencyMs ? ` ${p.latencyMs}ms` : ""}`).join(", ") || "none"}`);
        break;
      }
      await sleep(500);
    }
    if (c) await sleep(Number(c)); // optional pause after each reveal (for watching/screenshots)
    s = await post(`/api/host/shows/${id}/next`);
  }
  const stats = await get(`/api/host/shows/${id}/stats`);
  console.log(JSON.stringify(stats, null, 1));
  mkdirSync(resolve(ROOT, "spikes/results"), { recursive: true });
  appendFileSync(resolve(ROOT, "spikes/results/e2e.jsonl"), JSON.stringify({ at: new Date().toISOString(), showId: id, players: want, stats }) + "\n");
}
