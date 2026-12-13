// Registry of live WebSocket clients, so engines can push messages without importing the ws layer.
export interface Sink {
  send(msg: object): void;
}

const players = new Map<string, Set<Sink>>(); // pubkey -> sockets (normally one)
const showSinks = new Map<string, Set<Sink>>(); // showId -> players, screens and hosts watching it

function add<K>(m: Map<K, Set<Sink>>, k: K, s: Sink) {
  let set = m.get(k);
  if (!set) m.set(k, (set = new Set()));
  set.add(s);
}
function del<K>(m: Map<K, Set<Sink>>, k: K, s: Sink) {
  const set = m.get(k);
  if (!set) return;
  set.delete(s);
  if (!set.size) m.delete(k);
}

export const registry = {
  addPlayer: (pubkey: string, s: Sink) => add(players, pubkey, s),
  removePlayer: (pubkey: string, s: Sink) => del(players, pubkey, s),
  watchShow: (showId: string, s: Sink) => add(showSinks, showId, s),
  unwatchShow: (showId: string, s: Sink) => del(showSinks, showId, s),
  isOnline: (pubkey: string) => (players.get(pubkey)?.size ?? 0) > 0,
};

export const notify = {
  player(pubkey: string, msg: object) {
    for (const s of players.get(pubkey) ?? []) s.send(msg);
  },
  show(showId: string, msg: object) {
    for (const s of showSinks.get(showId) ?? []) s.send(msg);
  },
};
