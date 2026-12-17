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

  /** One-way prize channel (docs/ARCHITECTURE.md §9.1; G0 option A). Set ONE_WAY=false for option A2. */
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

  /** Sponsor escrow (docs/PAYMENTS.md, "Sponsor escrow"): one hold invoice per question, created by the hub. Opt-in. */
  escrow: env("ESCROW", "false") === "true",
  /** Tranche = prize × min(max players, this). Ignored when ESCROW_TRANCHE_CKB is set. */
  escrowCoverWinners: Number(env("ESCROW_COVER_WINNERS", "10")),
  /** Fixed tranche size in CKB (optional). */
  escrowTrancheShannons: Math.round(Number(env("ESCROW_TRANCHE_CKB", "0")) * CKB),
  /** How long the sponsor has to pay a tranche invoice. */
  escrowInvoiceExpirySecs: Number(env("ESCROW_INVOICE_EXPIRY_SECS", String(24 * 3600))),
  /** The sponsor's fnn JSON-RPC (demo: we run the sponsor node). Localhost / private network only. */
  sponsorRpc: env("SPONSOR_RPC", "http://127.0.0.1:8237"),
  /** Demo path: the server pays the tranche invoices from the sponsor node. Off = a third party pays them. */
  sponsorAutopay: env("SPONSOR_AUTOPAY", "true") === "true",

  /** Self-serve rooms (rooms.ts): anyone can open a show at /host, within these limits. */
  rooms: {
    enabled: env("PUBLIC_ROOMS", "true") === "true",
    maxQuestions: Number(env("ROOM_MAX_QUESTIONS", "10")),
    maxPrizeCkb: Number(env("ROOM_MAX_PRIZE_CKB", "10")),
    maxPlayers: Number(env("ROOM_MAX_PLAYERS", "20")),
    /** Public rooms in the lobby or running at once, and created per day. */
    maxOpen: Number(env("ROOM_MAX_OPEN", "8")),
    /** New player wallets (each gets a grant and a channel) one address may start per hour. Not applied to loopback addresses. */
    newWalletsPerIpHour: Number(env("NEW_WALLETS_PER_IP_HOUR", "30")),
    /** Open rooms one address may hold at once. */
    maxOpenPerIp: Number(env("ROOM_MAX_OPEN_PER_IP", "2")),
    maxPerDay: Number(env("ROOM_MAX_PER_DAY", "40")),
    perIpHour: Number(env("ROOM_PER_IP_HOUR", "5")),
    /** Hold invoices can lapse after about 4 h (fnn v0.10.1 default final expiry 160 min + the payer's random extra), while the page still says "locked". Keep scheduled rooms inside that. */
    maxAheadHours: Number(env("ROOM_MAX_AHEAD_HOURS", "4")),
    /** Close a room not started this long after creation (or its scheduled start), or stuck on a question. */
    lobbyHours: Number(env("ROOM_LOBBY_HOURS", "2")),
    stalledMins: Number(env("ROOM_STALLED_MINS", "30")),
    /** Close sooner: a lobby nobody has joined and with no scheduled start, or a one-seat (solo) room not started. */
    emptyLobbyMins: Number(env("ROOM_EMPTY_LOBBY_MINS", "30")),
  },
};
export const SHANNONS_PER_CKB = CKB;
