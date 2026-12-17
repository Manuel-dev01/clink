// Test tool: TCP proxies in front of the hub that can be cut on demand, to simulate the hub being
// unreachable (or restarting) without touching the real hub.
//
//   npx tsx scripts/bots/flaky-hub.ts [p2pListen=8249:8229] [rpcListen=8247:8227] [control=8246]
//
// Point the show server at the proxies: HUB_RPC=http://127.0.0.1:8247 and
// HUB_PUBLIC_ADDR=/ip4/127.0.0.1/tcp/8249/ws/p2p/<hub peer id>. Then:
//   curl -X POST "127.0.0.1:8246/down?what=p2p&secs=30"   players' nodes lose the hub
//   curl -X POST "127.0.0.1:8246/down?what=all&secs=30"   ... and the server loses its RPC (≈ hub restart)
//   curl -X POST "127.0.0.1:8246/linger?secs=70"          for the next 70 s, when a page goes away its
//                                                         connection to the hub stays open (iPhone Safari does this)
// While down, open connections are destroyed and new ones are refused.
import net from "node:net";
import http from "node:http";

const [p2pArg = "8249:8229", rpcArg = "8247:8227", controlArg = "8246"] = process.argv.slice(2);
const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);

function proxy(name: string, spec: string) {
  const [listen, target] = spec.split(":").map(Number);
  const socks = new Set<net.Socket>();
  const st = { down: false, lingerUntil: 0 };
  net
    .createServer((c) => {
      if (st.down) return c.destroy();
      const u = net.connect(target, "127.0.0.1");
      socks.add(c);
      socks.add(u);
      c.on("data", (d) => {
        // While lingering, the hub must not hear the page's goodbye either (a WebSocket close frame).
        if (Date.now() < st.lingerUntil && d[0] === 0x88 && d.length === 6 + (d[1] & 0x7f)) return;
        u.write(d);
      });
      u.pipe(c);
      const end = () => {
        c.destroy();
        u.destroy();
        socks.delete(c);
        socks.delete(u);
      };
      const gone = () => {
        const left = st.lingerUntil - Date.now();
        if (left <= 0) return end();
        log(`${name}: page gone, keeping its hub connection open ${Math.round(left / 1000)} s more`);
        setTimeout(end, left);
      };
      c.on("error", gone).on("close", gone);
      u.on("error", end).on("close", end);
    })
    .listen(listen, "127.0.0.1", () => log(`${name}: 127.0.0.1:${listen} → ${target}`));
  return {
    name,
    st,
    cut() {
      st.down = true;
      for (const s of socks) s.destroy();
      socks.clear();
    },
  };
}

const links = [proxy("p2p", p2pArg), proxy("rpc", rpcArg)];
http
  .createServer((req, res) => {
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/down") {
      const what = u.searchParams.get("what") ?? "p2p";
      const secs = Number(u.searchParams.get("secs") ?? 20);
      for (const l of links) if (what === "all" || l.name === what) l.cut();
      log(`DOWN ${what} for ${secs}s`);
      setTimeout(() => {
        for (const l of links) l.st.down = false;
        log(`UP ${what}`);
      }, secs * 1000);
    }
    if (u.pathname === "/linger") links[0].st.lingerUntil = Date.now() + Number(u.searchParams.get("secs") ?? 70) * 1000;
    res.end(JSON.stringify(Object.fromEntries(links.map((l) => [l.name, l.st.down ? "down" : "up"]))));
  })
  .listen(Number(controlArg), "127.0.0.1", () => log(`control on 127.0.0.1:${controlArg}`));
