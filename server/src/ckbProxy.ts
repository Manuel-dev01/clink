// A small CKB JSON-RPC proxy for our own nodes, on localhost.
//
// fnn downloads the genesis block (2.3 MB on testnet) from the CKB RPC every time it builds a funding
// transaction, and gives the call 10 seconds. Over a slow line that never finishes, so no player
// channel opens; from the VPS it took 0.5 to 8 s (Dec 15). The genesis block can't change, so it is
// fetched once and answered from memory. Everything else is passed on.
//
// Reads that fail in transit are tried again, then on the next RPC. Sending a transaction is passed on
// once: fnn decides whether to repeat that.
import Fastify from "fastify";

export interface RpcCall {
  id?: unknown;
  method?: string;
  params?: unknown[];
}
export type Upstream = (url: string, body: string, timeoutMs: number) => Promise<{ status: number; body: string }>;

const post: Upstream = async (url, body, timeoutMs) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(timeoutMs) });
  return { status: r.status, body: await r.text() };
};

const isGenesis = (c: RpcCall) => (c.method === "get_block_by_number" || c.method === "get_block_hash" || c.method === "get_header_by_number") && c.params?.[0] === "0x0";
const READ_ONLY = /^(get_|estimate_|local_node_info|tx_pool_info|tip_|sync_state)/;

export function makeProxy(urls: string[], upstream: Upstream = post, timeouts = { read: 4500, genesis: 180_000 }) {
  const kept = new Map<string, Promise<unknown>>(); // method + params → result, or the call in progress

  async function forward(call: RpcCall | RpcCall[], body: string): Promise<{ status: number; body: string }> {
    const retry = !Array.isArray(call) && READ_ONLY.test(call.method ?? "");
    const tries = retry ? [urls[0], ...urls] : [urls[0]]; // the first RPC twice, then the others
    let last: unknown;
    for (const url of tries) {
      try {
        const r = await upstream(url, body, timeouts.read);
        JSON.parse(r.body); // a cut-off or HTML answer is a failure
        return r;
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }

  async function fetchGenesis(call: RpcCall) {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: call.method, params: call.params });
    let last: unknown;
    for (let i = 0; i < 3; i++)
      for (const url of urls)
        try {
          const r = JSON.parse((await upstream(url, body, timeouts.genesis)).body) as { result?: unknown };
          if (r.result) return r.result;
          last = new Error("no result");
        } catch (e) {
          last = e;
        }
    throw last;
  }

  const reply = (id: unknown, result: unknown) => JSON.stringify({ jsonrpc: "2.0", id: id ?? null, result });

  /** One JSON-RPC request body in, the answer out. */
  return async function handle(body: string): Promise<{ status: number; body: string; cached: boolean }> {
    const call = JSON.parse(body) as RpcCall | RpcCall[];
    if (!Array.isArray(call) && isGenesis(call)) {
      const key = JSON.stringify([call.method, call.params]);
      const known = kept.get(key);
      const answer = known ?? fetchGenesis(call);
      if (!known) {
        kept.set(key, answer);
        answer.catch(() => kept.delete(key)); // ask again next time
      }
      return { status: 200, body: reply(call.id, await answer), cached: !!known };
    }
    return { ...(await forward(call, body)), cached: false };
  };
}

if (process.argv[1]?.endsWith("ckbProxy.ts")) {
  const urls = (process.env.CKB_PROXY_UPSTREAM ?? "https://testnet.ckbapp.dev/,https://testnet.ckb.dev/rpc").split(",");
  const port = Number(process.env.CKB_PROXY_PORT ?? "8115");
  const verbose = process.env.CKB_PROXY_LOG === "all";
  const handle = makeProxy(urls);
  const app = Fastify({ bodyLimit: 10_000_000 });
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => done(null, body));
  app.post("/", async (req, reply) => {
    const t = Date.now();
    const body = req.body as string;
    const method = /"method":"(\w+)"/.exec(body)?.[1];
    try {
      const r = await handle(body);
      if (verbose || Date.now() - t > 5000) console.log(new Date().toISOString(), method, r.status, r.body.length, "bytes", Date.now() - t, "ms", r.cached ? "cached" : "");
      return reply.code(r.status).type("application/json").send(r.body);
    } catch (e) {
      console.log(new Date().toISOString(), method, "FAILED", Date.now() - t, "ms", String((e as Error).message));
      return reply.code(502).send({ error: "CKB RPC unreachable" });
    }
  });
  await app.listen({ port, host: "127.0.0.1" });
  console.log("CKB RPC proxy on 127.0.0.1:" + port);
  const warm = () => handle('{"jsonrpc":"2.0","id":1,"method":"get_block_by_number","params":["0x0"]}').then(() => console.log(new Date().toISOString(), "genesis block ready"), () => setTimeout(warm, 10_000));
  void warm();
}
