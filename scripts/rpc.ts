// Call a local fnn JSON-RPC method. Usage:
//   npx tsx scripts/rpc.ts [--port 8227] <method> '<json params object>'
// Example: npx tsx scripts/rpc.ts node_info
//          npx tsx scripts/rpc.ts list_channels '{"pubkey":"0x..."}'
const args = process.argv.slice(2);
let port = 8227;
if (args[0] === "--port") {
  port = Number(args[1]);
  args.splice(0, 2);
}
const [method, raw] = args;
if (!method) {
  console.error("usage: rpc.ts [--port N] <method> [json]");
  process.exit(1);
}
const params = raw ? [JSON.parse(raw)] : [];
const res = await fetch(`http://127.0.0.1:${port}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});
const body = await res.json();
console.log(JSON.stringify(body.error ?? body.result, null, 2));
if (body.error) process.exit(2);
