// React hooks for the sponsor's in-browser wallet on /sponsor/:showId: one-tab lock, starting the
// node in its own keystore slot, the hub link, channels, on-chain balance, and keeping the screen
// awake while payments are held.
import { useCallback, useEffect, useRef, useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { getJson, type AppConfig } from "../lib/api";
import type { PlayerNode } from "../lib/fiberNode";
import { bootErrorText } from "../player/env";
import { keepHubLink, type HubLink as Link } from "../player/node";
import { hubChannels, type SponsorChannel } from "./sponsorNode";

/** Its own keystore slot and IndexedDB store (`keys:sponsor`, `gbam-testnet-sponsor`): never the player's "main". */
export const SPONSOR_SLOT = "sponsor";
const LOCK = "gbam-sponsor-wallet";

export type LockState = "pending" | "held" | "busy";

/**
 * One sponsor wallet per browser: two tabs would run two nodes on the same IndexedDB. Same
 * pattern as the player's lock (player/useWallet.ts), under its own name, so a sponsor can still
 * play in another tab. A tab that finds it taken waits in line and takes over when the other closes.
 */
export function useSponsorLock(enabled: boolean): LockState {
  const [s, setS] = useState<LockState>(() => ("locks" in navigator ? "pending" : "held"));
  useEffect(() => {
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
        setTimeout(() => navigator.locks.request(LOCK, () => hold()).catch(() => {}), 0);
      })
      .catch(() => setS("held"));
    return () => {
      gone = true;
      release();
    };
  }, [enabled]);
  return s;
}

export type Boot = "idle" | "booting" | "up" | "error";
export type HubLinkState = "connecting" | "up" | "down";

export interface SponsorWalletState {
  boot: Boot;
  bootError: string;
  cfg: AppConfig | null;
  node: PlayerNode | null;
  fresh: boolean;
  /** Opener reserve in shannons (lib/fiberNode.ts RESERVE_CKB), known once fiber-js is loaded. */
  reserve: number | null;
  hubLink: HubLinkState;
  /** undefined = not read yet */
  channels: SponsorChannel[] | undefined;
  /** On-chain balance of the wallet address, shannons; null = not read yet. */
  onchain: bigint | null;
  refresh: () => Promise<void>;
}

/** Start the sponsor's node once `enabled` turns true; keep it linked to the hub; poll channels and balance. */
export function useSponsorNode(enabled: boolean, cfgIn: AppConfig | null): SponsorWalletState {
  const [boot, setBoot] = useState<Boot>("idle");
  const [bootError, setBootError] = useState("");
  const [cfg, setCfg] = useState<AppConfig | null>(cfgIn);
  const [node, setNode] = useState<PlayerNode | null>(null);
  const [fresh, setFresh] = useState(false);
  const [reserve, setReserve] = useState<number | null>(null);
  const [hubLink, setHubLink] = useState<HubLinkState>("connecting");
  const [channels, setChannels] = useState<SponsorChannel[] | undefined>(undefined);
  const [onchain, setOnchain] = useState<bigint | null>(null);
  const linkRef = useRef<Link | null>(null);
  const nodeRef = useRef<{ node: PlayerNode; hubPubkey: string } | null>(null);

  const refresh = useCallback(async () => {
    const w = nodeRef.current;
    if (!w) return;
    try {
      setChannels(await hubChannels(w.node, w.hubPubkey));
    } catch {
      /* node busy; next poll */
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    let stop = false;
    (async () => {
      setBoot("booting");
      try {
        // fiber-js (16 MB) loads only now, after the sponsor asked for the wallet.
        const [c, fnode] = await Promise.all([cfgIn ? Promise.resolve(cfgIn) : getJson<AppConfig>("/api/config"), import("../lib/fiberNode")]);
        setCfg(c);
        setReserve(Number(fnode.RESERVE_CKB * fnode.SHANNONS));
        const n = await fnode.startPlayerNode({ hubAddr: c.hubAddr, ckbRpcUrl: c.ckbRpcUrl, slot: SPONSOR_SLOT, acceptChannels: false });
        if (stop) return;
        const w = { node: n, hubPubkey: c.hubPubkey };
        nodeRef.current = w;
        linkRef.current = keepHubLink(w, c.hubAddr, (up) => setHubLink((prev) => (up ? "up" : prev === "connecting" ? "connecting" : "down")));
        setNode(n);
        setFresh(n.fresh);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  // Channels with the hub.
  useEffect(() => {
    if (boot !== "up") return;
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [boot, refresh]);

  // What the hub sees: a browser node can keep a dead link listed for ~50 s, longer than fnn's 30 s
  // before it force-closes a channel with an unacknowledged TLC. Same signal players get over the
  // show socket (`hub_peer`), polled here from /api/hub/peer/:pubkey.
  useEffect(() => {
    if (boot !== "up" || !node) return;
    let stop = false;
    const tick = () =>
      getJson<{ connected: boolean; hubOk: boolean }>(`/api/hub/peer/${node.pubkey}`)
        .then((r) => {
          if (!stop && r.hubOk) linkRef.current?.remote(r.connected);
        })
        .catch(() => {});
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [boot, node]);

  // On-chain balance of the wallet address (the faucet deposit; the change cell and the close later).
  useEffect(() => {
    if (!node || !cfg) return;
    const client = new ccc.ClientPublicTestnet({ url: cfg.ckbRpcUrl });
    let stop = false;
    const read = () =>
      client
        .getBalance([node.lockScript])
        .then((b) => !stop && setOnchain(b))
        .catch(() => {});
    read();
    const id = setInterval(read, 10_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [node, cfg]);

  return { boot, bootError, cfg, node, fresh, reserve, hubLink, channels, onchain, refresh };
}

export type AwakeState = "off" | "on" | "unsupported" | "refused";

/**
 * While `active`: hold a screen wake lock (re-taken when the tab comes back to the front, since the
 * browser drops it when hidden) and ask before the tab is closed or reloaded.
 */
export function useKeepAwake(active: boolean): AwakeState {
  const [st, setSt] = useState<AwakeState>("off");
  useEffect(() => {
    if (!active) {
      setSt("off");
      return;
    }
    let sentinel: WakeLockSentinel | null = null;
    let stop = false;
    const take = async () => {
      if (!("wakeLock" in navigator)) return setSt("unsupported");
      if (document.visibilityState !== "visible" || (sentinel && !sentinel.released)) return;
      try {
        sentinel = await navigator.wakeLock.request("screen");
        if (stop) {
          sentinel.release().catch(() => {});
          return;
        }
        setSt("on");
        sentinel.addEventListener("release", () => !stop && setSt("off"));
      } catch {
        if (!stop) setSt("refused");
      }
    };
    const onVis = () => void take();
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    void take();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      stop = true;
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("beforeunload", onUnload);
      sentinel?.release().catch(() => {});
    };
  }, [active]);
  return st;
}
