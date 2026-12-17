// Cash-out box: cooperative close of the prize channel from the player's own node.
// Used on a show's end screen and on /wallet, so a player can cash out at any time.
import { useState } from "react";
import { ckb, short, txUrl } from "../lib/format";
import { cashOut, hubChannel, type ChannelView, type Wallet } from "./node";
import type { HubLink } from "./useWallet";
import { CheckIcon, WarnIcon } from "../lib/brand";

export function CashOut(p: {
  wallet: Wallet | null;
  channel: ChannelView | null | undefined;
  setChannel: (c: ChannelView | null) => void;
  hubLink: HubLink;
  onStarted?: (channelId: string) => void;
  /** Offer "Keep for next show" (end screen). */
  offerKeep?: boolean;
  /** Prizes of this show still on their way: closing the channel now would hold them up. */
  owed?: number;
}) {
  const [cash, setCash] = useState<"idle" | "closing" | "kept">("idle");
  const [err, setErr] = useState("");
  const { wallet, channel } = p;

  async function go() {
    if (!wallet || !channel) return;
    setCash("closing");
    setErr("");
    p.onStarted?.(channel.channelId);
    try {
      await cashOut(wallet, channel.channelId);
      let closed = false;
      for (let i = 0; i < 120; i++) {
        const c = await hubChannel(wallet, true);
        p.setChannel(c);
        if (c?.closeTx) {
          closed = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 2000));
      }
      if (!closed) setErr("The prize hub hasn't signed the close yet. Your coins are safe in the channel: try again later from your wallet page.");
    } catch (e) {
      setErr(`Cash-out failed: ${(e as Error).message}`);
    }
    setCash("idle");
  }

  if (channel === undefined) return <p className="p-fine">Reading your prize channel…</p>;
  if (channel?.closeTx && channel.forced)
    return (
      <div className="p-pend failed col">
        <div className="p-pend-head">
          <WarnIcon /> Your prize channel was force-closed
        </div>
        <p className="p-body soft">
          Usually because this wallet went offline while a prize was on its way. Its funds stay locked on-chain until the channel's
          safety delay ends, so keep this browser's wallet. A new channel is opened for your next prizes.
        </p>
        <a className="p-fine mono" href={txUrl(channel.closeTx)} target="_blank" rel="noreferrer">
          close tx {short(channel.closeTx)}
        </a>
      </div>
    );
  if (channel?.closeTx || channel?.state === "ShuttingDown" || cash === "closing") {
    const confirmed = channel?.state === "Closed";
    return (
      <div className="p-cash">
        <h2 className="p-cash-h">{confirmed ? "Cashed out" : "Cashing out"}</h2>
        <ol className="c-card p-steps">
          <li className={channel?.closeTx ? "done" : "active"}>
            <span className="p-step-dot">{channel?.closeTx ? <CheckIcon size={14} /> : 1}</span>
            <span className="p-step-t">
              <span className="p-step-l">Closing your prize channel</span>
              {!channel?.closeTx && <span className="p-step-bar" aria-hidden />}
            </span>
          </li>
          <li className={confirmed ? "done" : channel?.closeTx ? "active" : ""}>
            <span className="p-step-dot">{confirmed ? <CheckIcon size={14} /> : 2}</span>
            <span className="p-step-t">
              <span className="p-step-l">Waiting for the blockchain</span>
              {channel?.closeTx && !confirmed && <span className="p-step-bar" aria-hidden />}
            </span>
          </li>
          <li className={confirmed ? "done" : ""}>
            <span className="p-step-dot">{confirmed ? <CheckIcon size={14} /> : 3}</span>
            <span className="p-step-t">
              <span className="p-step-l">Confirmed at your address</span>
            </span>
          </li>
        </ol>
        {!confirmed && !err && <p className="p-body soft">Not confirmed yet. Keep this tab open; it takes about a minute.</p>}
        {confirmed && location.pathname !== "/wallet" && (
          <a className="p-fine-link" href="/wallet">
            Keep your coins safe: back up your wallet key, or send them to another wallet →
          </a>
        )}
        {channel?.closeTx && (
          <a className="p-fine-link" data-bot="close-tx" href={txUrl(channel.closeTx)} target="_blank" rel="noreferrer">
            Track it on the explorer ({short(channel.closeTx)})
          </a>
        )}
        {err && (
          <p className="p-error-detail" data-bot="cash-err">
            {err}
          </p>
        )}
      </div>
    );
  }
  if (!channel) return <p className="p-fine">No prize channel open in this wallet.</p>;
  if (channel.state !== "ChannelReady") return <p className="p-fine">Your prize channel is still opening ({channel.state}).</p>;

  const hubUp = p.hubLink === "up";
  const waitPrizes = (p.owed ?? 0) > 0;
  return (
    <div className="p-cash">
      {cash === "idle" && (
        <div className="p-actions">
          <button className="c-btn two-line" data-bot="cashout" onClick={go} disabled={!hubUp || waitPrizes}>
            <span>Cash out {ckb(channel.local)} CKB</span>
            <span className="sub">{waitPrizes ? "Wait for your last prize to land first" : "Plus your 100 CKB reserve, to this browser's CKB address · about a minute"}</span>
          </button>
          {p.offerKeep && (
            <button className="c-btn ghost two-line" onClick={() => setCash("kept")}>
              <span>Keep for next show</span>
              <span className="sub mute">You'll be ready in seconds</span>
            </button>
          )}
        </div>
      )}
      {!hubUp && (
        <p className="p-status warn">Cash-out needs the prize hub online. {p.hubLink === "down" ? "Reconnecting to it…" : "Connecting to it…"}</p>
      )}
      {cash === "kept" && <p className="p-body soft">Your channel stays open: next show, you're ready in seconds. Don't clear this site's data, or the wallet is lost.</p>}
      {err && (
        <p className="p-error-detail" data-bot="cash-err">
          {err}
        </p>
      )}
    </div>
  );
}
