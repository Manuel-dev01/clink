// Small pieces shared by the show page and the wallet page.
import { ckb } from "../lib/format";
import { OfflineIcon, Wordmark } from "../lib/brand";
import type { EnvProblem } from "./env";
import type { HubLink } from "./useWallet";

export function Shell({ children, connected, balance, home = true }: { children: React.ReactNode; connected?: boolean; balance?: number; home?: boolean }) {
  return (
    <div className="player">
      <header className="p-bar">
        <Wordmark size={21} href={home ? "/" : undefined} />
        {balance != null ? (
          <span className="p-bal" aria-label={`Balance ${ckb(balance)} CKB`}>
            <span className="c-coin" aria-hidden />
            {ckb(balance)} CKB
          </span>
        ) : (
          <span className="c-tag p-net">TESTNET</span>
        )}
      </header>
      {connected === false && (
        <div className="p-banner" role="status" data-bot="status">
          <OfflineIcon />
          Reconnecting to the show…
        </div>
      )}
      <main className="p-main">{children}</main>
    </div>
  );
}

/** The player's node and the hub: a lost link means prizes can't arrive until it's back. */
export function HubLine({ hubLink, hubOk }: { hubLink?: HubLink; hubOk?: boolean }) {
  if (hubOk === false)
    return (
      <div className="p-status warn" role="status" data-bot="status">
        The prize hub is offline. Keep playing: prizes are paid as soon as it's back.
      </div>
    );
  if (hubLink === "down")
    return (
      <div className="p-status warn" role="status" data-bot="status">
        Reconnecting to the prize hub… (retrying every 5 s)
      </div>
    );
  if (hubLink === "connecting")
    return (
      <div className="p-status" role="status" data-bot="status">
        <span className="p-dot" aria-hidden /> Connecting to the prize hub…
      </div>
    );
  return null;
}

/** Full-height message screen: big serif headline, body, actions at the thumb. */
export function Notice({ title, children, actions, eyebrow, bot }: { title: React.ReactNode; children?: React.ReactNode; actions?: React.ReactNode; eyebrow?: React.ReactNode; bot?: string }) {
  return (
    <section className="p-notice" data-bot={bot}>
      <div className="p-notice-body">
        {eyebrow}
        <h1 className="serif p-h1">{title}</h1>
        {children}
      </div>
      {actions && <div className="p-actions">{actions}</div>}
    </section>
  );
}

export function BusyTab() {
  return (
    <Shell>
      <Notice
        bot="busy"
        eyebrow={
          <div className="p-tabs" aria-hidden>
            <span />
            <span className="on" />
          </div>
        }
        title="Clink! is open in another tab."
      >
        <p className="p-body">Your wallet can only run in one tab at a time, so your prizes never get mixed up.</p>
        <p className="p-body mute">Close the other tab: this one takes over by itself.</p>
      </Notice>
    </Shell>
  );
}

export function Unsupported({ problem }: { problem: EnvProblem }) {
  const copy = () => navigator.clipboard?.writeText(location.href).catch(() => {});
  return (
    <Shell>
      <Notice
        bot="unsupported"
        title={problem.title}
        actions={
          <button className="c-btn ghost" onClick={copy}>
            Copy the show link
          </button>
        }
      >
        <p className="p-body">{problem.detail}</p>
        <ul className="p-options">
          <li>Play on an Android phone with Chrome</li>
          <li>Or a laptop with Chrome or Edge</li>
          <li>Or follow along on the big screen</li>
        </ul>
      </Notice>
    </Shell>
  );
}
