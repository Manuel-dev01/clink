// Does the hub see this node right now? For the sponsor's in-browser wallet (/sponsor/:id).
//
// A browser node can keep a dead hub link in its own list_peers for ~50 s (SPIKES.md, hub-link
// probe), longer than fnn's 30 s PEER_CHANNEL_RESPONSE_TIMEOUT before it force-closes a channel
// with an unacknowledged TLC. Players get the hub's view over the show socket (`hub_peer`); a
// sponsor's page has no player socket, so it polls this instead and redials when the hub stops
// seeing it. Read from the cached list_peers (refreshed every 2 s), never a new hub call.
//
// Only for nodes that are not players: player presence stays off the public API.
import { db } from "./db.ts";
import { hubState } from "./hubState.ts";

export const PUBKEY_RE = /^(0x)?0[23][0-9a-f]{64}$/i;
const bare = (pk: string) => pk.replace(/^0x/i, "").toLowerCase();

export class PeerQueryError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

export function hubPeerStatus(pubkey: string) {
  if (!PUBKEY_RE.test(pubkey)) throw new PeerQueryError(400, "bad pubkey");
  const want = bare(pubkey);
  const isPlayer = db.prepare("SELECT 1 FROM players WHERE lower(pubkey) IN (?, ?)").get(want, `0x${want}`) != null;
  if (isPlayer) throw new PeerQueryError(403, "player nodes get this over the show socket");
  let connected = false;
  for (const p of hubState.peers) if (bare(p) === want) connected = true;
  return { connected, hubOk: hubState.ok, checkedAt: hubState.updatedAt };
}
