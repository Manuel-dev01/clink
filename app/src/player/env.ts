// Can this browser run the player's Fiber node? Checked before the node starts, so the player
// gets a plain explanation instead of a stack trace.

/** iPhone / iPad, including iPadOS that reports itself as a Mac. */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** In-app browsers (WhatsApp, Instagram, Facebook, X, Telegram, TikTok...) often lack isolation or storage. */
export function isInAppBrowser(): boolean {
  return /FBAN|FBAV|Instagram|Line\/|WhatsApp|Twitter|Telegram|TikTok|musical_ly|; wv\)/i.test(navigator.userAgent);
}

export const IOS_NOTE =
  "iPhone is new here: it has passed our tests in Apple's iPhone simulator, not yet on a real iPhone. Keep Safari open and in front during the show. If setup stalls, an Android phone or a computer is the safe choice.";

export interface EnvProblem {
  title: string;
  detail: string;
}

export function envProblem(): EnvProblem | null {
  const isolated = typeof crossOriginIsolated !== "undefined" && crossOriginIsolated && typeof SharedArrayBuffer !== "undefined";
  if (!isolated) {
    if (isIOS())
      return {
        title: "This browser can't run the Clink! wallet",
        detail: "Open the link in Safari itself, not inside another app. If it still won't start, use an Android phone or a computer.",
      };
    if (isInAppBrowser())
      return {
        title: "Open this link in your browser",
        detail: "In-app browsers can't run the Clink! wallet. Use the menu (⋮ or ⋯) and choose \"Open in browser\" (Chrome, Edge or Firefox).",
      };
    return {
      title: "This browser can't run the Clink! wallet",
      detail:
        "The page isn't cross-origin isolated (no SharedArrayBuffer), which the in-browser Fiber node needs. Open the link in a recent Chrome, Edge or Firefox on Android or a computer.",
    };
  }
  if (typeof WebAssembly === "undefined" || typeof Worker === "undefined")
    return { title: "This browser can't run the Clink! wallet", detail: "It needs WebAssembly and Web Workers. Use a recent Chrome, Edge or Firefox." };
  if (typeof indexedDB === "undefined")
    return { title: "Storage is blocked", detail: "The wallet is kept in this browser's storage (IndexedDB), which is off here. Private windows often block it: use a normal window." };
  return null;
}

/** Friendlier text for a failed node start. */
export function bootErrorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Couldn't reach the Clink! server. Check your connection and try again.";
  if (/QuotaExceeded|storage/i.test(m)) return `Your browser refused to store the wallet (${m}). Free some space or leave private mode.`;
  return m;
}

// ---------------------------------------------------------------- small localStorage helpers

export function lsGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
export function lsSet(k: string, v: string | null) {
  try {
    if (v == null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage off: nothing to remember */
  }
}
