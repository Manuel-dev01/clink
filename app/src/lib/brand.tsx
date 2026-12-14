// Clink! brand pieces shared by every page: wordmark, player coins, answer shapes, small icons.

/** "Clink" + the exclamation-mark-as-coin glyph. Size follows font-size. */
export function Wordmark({ size = 21, href }: { size?: number; href?: string }) {
  const inner = (
    <>
      Clink
      <svg viewBox="0 0 44 66" aria-hidden>
        <rect x="12" y="2" width="14" height="36" rx="7" fill="currentColor" />
        <circle cx="19" cy="52" r="9.5" fill="var(--gold)" />
        <path d="M29.7 43A14 14 0 0 1 29.7 61" fill="none" stroke="var(--gold)" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    </>
  );
  return href ? (
    <a className="c-wordmark" href={href} style={{ fontSize: size }} aria-label="Clink!">
      {inner}
    </a>
  ) : (
    <span className="c-wordmark" style={{ fontSize: size }} aria-label="Clink!">
      {inner}
    </span>
  );
}

const COIN_COLOURS = ["var(--coin-0)", "var(--coin-1)", "var(--coin-2)", "var(--coin-3)", "var(--coin-4)"];
/** Stable coin colour for a player (by pubkey or name). */
export function coinColour(key: string | null | undefined) {
  if (!key) return COIN_COLOURS[0];
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return COIN_COLOURS[h % COIN_COLOURS.length];
}
export const initial = (name: string | null | undefined) => (name?.trim()?.[0] ?? "?").toUpperCase();

/** A player's coin: their initial on their colour. */
export function Avatar({ name, colourKey, size = 40, me = false, className = "" }: { name?: string | null; colourKey?: string | null; size?: number; me?: boolean; className?: string }) {
  return (
    <span
      className={`c-avatar${me ? " me" : ""} ${className}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4), background: coinColour(colourKey ?? name) }}
      aria-hidden
    >
      {initial(name)}
    </span>
  );
}

/** Answer shapes ▲ ◆ ● ■, the same on phones and the big screen. */
export function Shape({ i, size = 16 }: { i: number; size?: number }) {
  const p = { width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": true } as const;
  switch (i % 4) {
    case 0:
      return <svg {...p}><path d="M12 3 22 21H2z" fill="currentColor" /></svg>;
    case 1:
      return <svg {...p}><path d="M12 2 22 12 12 22 2 12z" fill="currentColor" /></svg>;
    case 2:
      return <svg {...p}><circle cx="12" cy="12" r="10" fill="currentColor" /></svg>;
    default:
      return <svg {...p}><rect x="3" y="3" width="18" height="18" rx="3" fill="currentColor" /></svg>;
  }
}
export const SHAPE_NAMES = ["triangle", "diamond", "circle", "square"];

export function LockIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d="M8 11V7a4 4 0 0 1 8 0v4" />
    </svg>
  );
}
export function CheckIcon({ size = 16, colour = "#fff" }: { size?: number; colour?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={colour} strokeWidth="3" strokeLinecap="round" aria-hidden>
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}
export function CrossIcon({ size = 14, colour = "currentColor" }: { size?: number; colour?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={colour} strokeWidth="3" strokeLinecap="round" aria-hidden>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}
export function ArrowIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}
export function RetryIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5" />
    </svg>
  );
}
export function WarnIcon({ size = 20, colour = "var(--bad-soft)" }: { size?: number; colour?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={colour} strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M12 3 22 21H2zM12 10v4M12 17h.01" />
    </svg>
  );
}
export function OfflineIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden>
      <path d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.8M19 13a10 10 0 0 0-2.3-1.6M12 20h.01" />
    </svg>
  );
}
