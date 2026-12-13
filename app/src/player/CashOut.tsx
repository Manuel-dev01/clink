// Cash-out box: cooperative close of the prize channel from the player's own node.
// Used on a show's end screen and on /wallet, so a player can cash out at any time.
import { useState } from "react";
import { ckb, short, txUrl } from "../lib/format";
import { cashOut, hubChannel, type ChannelView, type Wallet } from "./node";
import type { HubLink } from "./useWallet";

export function CashOut(p: {
  wallet: Wallet | null;
  channel: ChannelView | null | undefined;
  setChannel: (c: ChannelView | null) => void;
  hubLink: HubLink;
  onStarted?: (channelId: string) => void;
  /** Offer "Keep for next show" (end screen). */
  offerKeep?: boolean;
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
      for (let i = 0; i < 120; i++) {
        const c = await hubChannel(wallet, true);
        p.setChannel(c);
        if (c?.closeTx) break;
        await new Promise((r) => setTimeout(r, 2000));
      }
    } catch (e) {
      setErr(`Cash-out failed: ${(e as Error).message}`);
    }
    setCash("idle");
  }

  if (channel === undefined) return <p className="fine">Reading your prize channel…</p>;
  if (channel?.closeTx && channel.forced)
    return (
      <p className="warn-t">
        Your prize channel was force-closed (
        <a href={txUrl(channel.closeTx)} target="_blank" rel="noreferrer">
          {short(channel.closeTx)}
        </a>
        ), usually because this wallet went offline while a prize was on its way. Its funds stay locked on-chain until the
        channel's safety delay ends, so keep this browser's wallet. A new channel is opened for your next prizes.
      </p>
    );
  if (channel?.closeTx)
    return (
      <p className="cashed">
        Cashed out on-chain:{" "}
        <a href={txUrl(channel.closeTx)} target="_blank" rel="noreferrer">
          {short(channel.closeTx)}
        </a>
        {channel.state !== "Closed" && <span className="fine"> (confirming…)</span>}
      </p>
    );
  if (!channel) return <p className="fine">No prize channel open in this wallet.</p>;
  if (channel.state === "ShuttingDown" || cash === "closing")
    return <p>Closing your channel… this takes about a minute. Keep this tab open.</p>;
  if (channel.state !== "ChannelReady") return <p className="fine">Your prize channel is still opening ({channel.state}).</p>;

  const hubUp = p.hubLink === "up";
  return (
    <div className="cashout">
      <p className="fine">
        Cashing out closes your prize channel and sends {ckb(channel.local)} CKB of winnings plus your 100 CKB reserve to your
        wallet address on-chain. Next show, a new channel is opened for you.
      </p>
      {cash === "idle" && (
        <div className="row">
          <button className="big" onClick={go} disabled={!hubUp}>
            Cash out
          </button>
          {p.offerKeep && (
            <button className="ghost" onClick={() => setCash("kept")}>
              Keep for next show
            </button>
          )}
        </div>
      )}
      {!hubUp && (
        <p className="fine warn-t">Cash-out needs the prize hub online. {p.hubLink === "down" ? "Reconnecting to it…" : "Connecting to it…"}</p>
      )}
      {cash === "kept" && <p className="fine">Your channel stays open: next show, you're ready in seconds. Don't clear this site's data, or the wallet is lost.</p>}
      {err && <p className="err">{err}</p>}
    </div>
  );
}
