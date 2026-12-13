// Small pieces shared by the show page and the wallet page.
import { ckb } from "../lib/format";
import type { EnvProblem } from "./env";
import type { HubLink } from "./useWallet";

export function Shell({ children, connected, balance }: { children: React.ReactNode; connected?: boolean; balance?: number }) {
  return (
    <div className="player">
      <header className="bar">
        <span className="logo-sm">Clink!</span>
        {balance != null && <span className="bal">{ckb(balance)} CKB</span>}
        {connected === false && <span className="pill warn">reconnecting to the show…</span>}
      </header>
      <main>{children}</main>
    </div>
  );
}

/** The player's node and the hub: a lost link means prizes can't arrive until it's back. */
export function HubLine({ hubLink, hubOk }: { hubLink?: HubLink; hubOk?: boolean }) {
  if (hubOk === false)
    return <div className="statusline warn">The prize hub is offline. Keep playing: prizes are paid as soon as it's back.</div>;
  if (hubLink === "down") return <div className="statusline warn">Reconnecting to the prize hub… (retrying every 5 s)</div>;
  if (hubLink === "connecting") return <div className="statusline">Connecting to the prize hub…</div>;
  return null;
}

export function BusyTab() {
  return (
    <Shell>
      <div className="card center busy-tab">
        <h2>Clink! is open in another tab</h2>
        <p>Your wallet can only run in one tab at a time. Close the other tab: this one takes over by itself.</p>
      </div>
    </Shell>
  );
}

export function Unsupported({ problem }: { problem: EnvProblem }) {
  return (
    <Shell>
      <div className="card center unsupported">
        <h2>{problem.title}</h2>
        <p>{problem.detail}</p>
        <p className="fine">Clink! runs a real Fiber payment node inside the page; that needs a recent browser with cross-origin isolation.</p>
      </div>
    </Shell>
  );
}
