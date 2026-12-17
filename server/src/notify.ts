// Registry of live WebSocket clients, so engines can push messages without importing the ws layer.
export interface Sink {
  send(msg: object): void;
}

const players = new Map<string, Set<Sink>>(); // pubkey -> sockets (normally one)
const showSinks = new Map<string, Set<Sink>>(); // showId -> players, screens and hosts watching it
const hidden = new WeakSet<Sink>(); // player sockets whose page reported document.visibilityState = "hidden"
const unlinked = new WeakSet<Sink>(); // player sockets whose node reported that it is not linked to the hub
const away = new Set<string>(); // players whose last socket closed while their page was hidden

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
  addPlayer: (pubkey: string, s: Sink) => {
    add(players, pubkey, s);
    away.delete(pubkey);
  },
  removePlayer: (pubkey: string, s: Sink) => {
    del(players, pubkey, s);
    if (hidden.has(s) && !players.has(pubkey)) away.add(pubkey);
  },
  watchShow: (showId: string, s: Sink) => add(showSinks, showId, s),
  unwatchShow: (showId: string, s: Sink) => del(showSinks, showId, s),
  isOnline: (pubkey: string) => (players.get(pubkey)?.size ?? 0) > 0,
  onlinePlayers: () => [...players.keys()],
  setVisible: (s: Sink, visible: boolean) => (visible ? hidden.delete(s) : hidden.add(s)),
  /**
   * Every socket of this player says its page is hidden (phone locked, app switched), or the last one
   * closed like that: phones cut a background page's connections, and the hub can list the sleeping
   * node as connected for a little longer. Ends when the page is back and says hello.
   */
  isHidden: (pubkey: string) => {
    const set = players.get(pubkey);
    return set ? [...set].every((s) => hidden.has(s)) : away.has(pubkey);
  },
  setLinked: (s: Sink, linked: boolean) => (linked ? unlinked.delete(s) : unlinked.add(s)),
  /**
   * Every page of this player says its own node has no link to the hub. The hub may still list them:
   * iPhone Safari keeps a reloaded page's old connection open for about a minute, and a payment sent
   * down it is never answered, so the hub force-closes the channel (SPIKES.md S5).
   */
  isUnlinked: (pubkey: string) => {
    const set = players.get(pubkey);
    return !!set && [...set].every((s) => unlinked.has(s));
  },
};

export const notify = {
  player(pubkey: string, msg: object) {
    for (const s of players.get(pubkey) ?? []) s.send(msg);
  },
  show(showId: string, msg: object) {
    for (const s of showSinks.get(showId) ?? []) s.send(msg);
  },
  /** Every socket watching any show (players, screens, hosts). */
  everyone(msg: object) {
    const all = new Set<Sink>();
    for (const set of showSinks.values()) for (const s of set) all.add(s);
    for (const s of all) s.send(msg);
  },
};
