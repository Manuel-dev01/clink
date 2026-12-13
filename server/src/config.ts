// Server configuration, from environment variables (see server/.env.example).
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const env = (k: string, d?: string) => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`missing env ${k}`);
  return v;
};
const CKB = 100_000_000;

export const config = {
  port: Number(env("PORT", "8787")),
  host: env("HOST", "127.0.0.1"),
  dbPath: env("DB_PATH", resolve(ROOT, ".local/gbam.sqlite")),
  /** Built player app to serve (production / docker); empty = don't serve static files. */
  appDist: env("APP_DIST", ""),
  /** Shared secret for the host console. */
  hostToken: env("HOST_TOKEN", "dev-host-token"),

  /** The hub's JSON-RPC. Must stay on localhost / a private network. */
  hubRpc: env("HUB_RPC", "http://127.0.0.1:8227"),
  /** The multiaddr browsers dial, e.g. /dns4/hub.example.com/tcp/443/wss/p2p/Qm... */
  hubPublicAddr: env("HUB_PUBLIC_ADDR", ""),
  /** CKB RPC endpoints handed to browser nodes, round-robin (spreads public-RPC load). */
  ckbRpcUrls: env("CKB_RPC_URLS", "https://testnet.ckbapp.dev/,https://testnet.ckb.dev/rpc").split(","),
  /** CKB RPC the server itself uses for grants and balances. */
  ckbRpcServer: env("CKB_RPC_SERVER", "https://testnet.ckbapp.dev/"),
  treasuryKeyPath: env("TREASURY_KEY_PATH", resolve(ROOT, ".local/nodes/treasury/ckb/key")),

  /** One-way prize channel (RESEARCH.md finding 1; G0 option A). Set ONE_WAY=false for option A2. */
  oneWay: env("ONE_WAY", "true") === "true",
  /** Grant = 100 reserve + 61 minimum change cell + fee headroom (SPIKES.md S3). */
  grantShannons: Number(env("GRANT_CKB", "162")) * CKB,
  channelShannons: Number(env("CHANNEL_CKB", "400")) * CKB,
  grantWaveMs: Number(env("GRANT_WAVE_MS", "10000")),
  openConcurrency: Number(env("OPEN_CONCURRENCY", "8")),
  openMaxAttempts: Number(env("OPEN_MAX_ATTEMPTS", "3")),

  payoutConcurrency: Number(env("PAYOUT_CONCURRENCY", "25")),
  /** Inflight longer than this is handed to the reconcile loop. */
  payoutFastPollMs: 20_000,
  /** Max attempts per payout: the first try plus at most two retries. */
  payoutMaxAttempts: 3,
  invoiceWaitMs: Number(env("INVOICE_WAIT_MS", "15000")),
};
export const SHANNONS_PER_CKB = CKB;
