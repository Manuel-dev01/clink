// React hooks shared by the show page (/s/:id) and the wallet page (/wallet): one-tab lock,
// starting the player's Fiber node, the hub link and the channel balance.
import { useCallback, useEffect, useRef, useState } from "react";
import { getJson, type AppConfig } from "../lib/api";
import { bootErrorText } from "./env";
import { hubChannel, keepHubLink, type ChannelView, type HubLink as Link, type Wallet } from "./node";

export const WALLET_SLOT = "main";
const LOCK = "gbam-wallet";

export type LockState = "pending" | "held" | "busy";

/**
 * One wallet per browser: a second tab would start a second node on the same IndexedDB.
 * The node may only start once this returns "held" (and `enabled` is true). A tab that finds the lock taken shows
 * "busy" and queues for the lock, so it takes over by itself when the other tab closes.
 */
export function useWalletLock(enabled: boolean): LockState {
  const [s, setS] = useState<LockState>(() => ("locks" in navigator ? "pending" : "held"));
  useEffect(() => {
    // Only pages that will start the node take the lock (not an unsupported browser, not /wallet without a wallet).
    if (!enabled || !("locks" in navigator)) return;
    let release: () => void = () => {};
    let gone = false;
    const hold = () => {
      if (gone) return;
      setS("held");
      return new Promise<void>((r) => (release = r));
    };
    navigator.locks
      .request(LOCK, { ifAvailable: true }, (lock) => {
        if (lock) return hold();
        if (gone) return;
        setS("busy");
        // Wait in line (outside this callback, which must return to free the ifAvailable request).
        setTimeout(() => navigator.locks.request(LOCK, () => hold()).catch(() => {}), 0);
      })
      .catch(() => setS("held")); // locks API present but refused (e.g. opaque origin): don't block play
    return () => {
      gone = true;
      release();
    };
  }, [enabled]);
  return s;
}

export type Boot = "idle" | "booting" | "up" | "error";
/** "connecting": not reached yet since the node started; "down": was connected, lost it. */
export type HubLink = "connecting" | "up" | "down";

async function fetchConfig(tries = 5): Promise<AppConfig> {
  for (let i = 1; ; i++) {
    try {
      return await getJson<AppConfig>("/api/config");
    } catch (e) {
      if (i >= tries) throw e;
      await new Promise((r) => setTimeout(r, 1500 * i));
    }
  }
}

/** Start the player's node once `enabled` turns true; keep it linked to the hub; poll the prize channel. */
export function useWalletNode(enabled: boolean) {
  const [boot, setBoot] = useState<Boot>("idle");
  const [bootError, setBootError] = useState("");
  const [cfg, setCfg] = useState<AppConfig | null>(null);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [hubLink, setHubLink] = useState<HubLink>("connecting");
  // undefined = not read yet; null = no channel with the hub
  const [channel, setChannel] = useState<ChannelView | null | undefined>(undefined);
  /** Counts up each time the node keeps failing to link to the hub (see keepHubLink). */
  const [hubStuck, setHubStuck] = useState(0);
  const walletRef = useRef<Wallet | null>(null);
  const linkRef = useRef<Link | null>(null);
  /** Feed the show server's view of the hub link (`hub_peer` messages) to the redialer. */
  const hubPeer = useCallback((connected: boolean) => linkRef.current?.remote(connected), []);

  const refreshChannel = useCallback(async () => {
    const w = walletRef.current;
    if (!w) return;
    try {
      setChannel(await hubChannel(w, true));
    } catch {
      /* node busy */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    (async () => {
      setBoot("booting");
      try {
        // fiber-js is a 16 MB module: load it only when the wallet starts, so the join screen and
        // the rest of the page render first.
        const [c, { startPlayerNode, RESERVE_CKB }] = await Promise.all([fetchConfig(), import("../lib/fiberNode")]);
        setCfg(c);
        // A start that never finishes would leave the page on "Starting your wallet" for good: after
        // 2 minutes, say so (the error screen offers a reload).
        const node = await Promise.race([
          startPlayerNode({
            hubAddr: c.hubAddr,
            ckbRpcUrl: c.ckbRpcUrl,
            slot: WALLET_SLOT,
            minChannelCkb: BigInt(Math.floor(c.channel / 1e8)) - RESERVE_CKB,
          }),
          new Promise<never>((_, no) => setTimeout(() => no(new Error("The wallet took too long to start. Reload the page to try again.")), 120_000)),
        ]);
        if (stop) return;
        const w: Wallet = { node, hubPubkey: c.hubPubkey };
        walletRef.current = w;
        if (import.meta.env.DEV) (window as unknown as { __gbamWallet?: Wallet }).__gbamWallet = w; // for scripts/bots
        linkRef.current = keepHubLink(w, c.hubAddr, (up) => setHubLink((prev) => (up ? "up" : prev === "connecting" ? "connecting" : "down")), () => setHubStuck((n) => n + 1));
        setWallet(w);
        setBoot("up");
      } catch (e) {
        if (stop) return;
        setBoot("error");
        setBootError(bootErrorText(e));
      }
    })();
    return () => {
      stop = true;
      linkRef.current?.stop();
    };
  }, [enabled]);

  useEffect(() => {
    if (boot !== "up") return;
    refreshChannel();
    const id = setInterval(refreshChannel, 4000);
    return () => clearInterval(id);
  }, [boot, refreshChannel]);

  return { boot, bootError, cfg, wallet, walletRef, hubLink, hubStuck, hubPeer, channel, setChannel, refreshChannel };
}
