import { useEffect, useState } from "react";

/** Re-render every `ms` while `on`. */
export function useTicker(on: boolean, ms = 500) {
  const [, force] = useState(0);
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => force((x) => x + 1), ms);
    return () => clearInterval(id);
  }, [on, ms]);
}

/** Milliseconds until the scheduled start by the server clock; null when there is none or it has passed. */
export function untilStart(startsAt: number | null | undefined, now: number): number | null {
  if (startsAt == null) return null;
  const left = startsAt - now;
  return left > 0 ? left : null;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "2:14", "1:02:14", or "3d 4h" for a start days away. */
export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86400);
  if (d >= 1) return `${d}d ${Math.floor((s % 86400) / 3600)}h`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** Spoken form for screen readers: "about 3 minutes". */
export function sayCountdown(ms: number): string {
  const min = Math.round(ms / 60000);
  if (min < 1) return "less than a minute";
  if (min < 90) return `about ${min} minute${min > 1 ? "s" : ""}`;
  const h = Math.round(min / 60);
  return h < 36 ? `about ${h} hours` : `about ${Math.round(h / 24)} days`;
}
