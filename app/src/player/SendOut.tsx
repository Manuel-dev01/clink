// "Send to another wallet": moves everything at this browser wallet's CKB address to an address the
// player owns elsewhere (JoyID, Neuron, ...). Signed here, with the key that only this browser holds;
// no server is involved. Offered only when no prize channel is open, so channel funds are never touched.
import { useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { kvGet, type PlayerKeys } from "../lib/keystore";
import { addrUrl, ckb, txUrl } from "../lib/format";
import type { PlayerNode } from "../lib/fiberNode";
import { WALLET_SLOT } from "./useWallet";

const MIN_SEND = 62n * 100_000_000n; // a plain output needs 61 CKB, plus room for the fee

type Phase = "idle" | "confirm" | "sending" | "sent";

export function SendOut({ node, ckbRpcUrl, onchain }: { node: PlayerNode; ckbRpcUrl: string; onchain: bigint | null }) {
  const [to, setTo] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [err, setErr] = useState("");
  const [hash, setHash] = useState("");

  const trimmed = to.trim();
  const problem = (() => {
    if (!trimmed) return "";
    if (trimmed.startsWith("ckb1")) return "That's a mainnet address. Clink! runs on testnet: use a testnet address (it starts with ckt1).";
    if (!trimmed.startsWith("ckt1")) return "A CKB testnet address starts with ckt1.";
    if (trimmed === node.address) return "That's this wallet's own address.";
    return "";
  })();

  if (onchain != null && onchain < MIN_SEND && phase !== "sent") {
    return null; // nothing worth sending (a cell needs 61 CKB)
  }

  const send = async () => {
    setErr("");
    setPhase("sending");
    try {
      const client = new ccc.ClientPublicTestnet({ url: ckbRpcUrl });
      const dest = await ccc.Address.fromString(trimmed, client);
      const keys = await kvGet<PlayerKeys>(`keys:${WALLET_SLOT}`);
      if (!keys) throw new Error("This browser's wallet key was not found.");
      const signer = new ccc.SignerCkbPrivateKey(client, ccc.hexFrom(keys.ckbKey));
      // Refuse unless this key really controls the address the page shows.
      const own = (await signer.getRecommendedAddressObj()).script;
      if (!own.eq(ccc.Script.from(node.lockScript))) throw new Error("This wallet's key doesn't match its address, so nothing was sent.");
      const tx = ccc.Transaction.from({ outputs: [{ lock: dest.script }] });
      await tx.completeInputsAll(signer); // plain CKB cells only (no type script, no data)
      await tx.completeFeeChangeToOutput(signer, 0, 1000); // send everything minus the fee
      setHash(await signer.sendTransaction(tx));
      setPhase("sent");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setPhase("confirm");
    }
  };

  if (phase === "sent")
    return (
      <div className="p-send">
        <h2 className="p-send-h">Sent</h2>
        <p className="p-body">
          Everything in this wallet is on its way to{" "}
          <a className="p-fine-link" href={addrUrl(trimmed)} target="_blank" rel="noreferrer">
            {trimmed.slice(0, 10)}…{trimmed.slice(-6)}
          </a>
          . It usually confirms within a minute.
        </p>
        <a className="p-fine-link" href={txUrl(hash)} target="_blank" rel="noreferrer">
          Track it on the explorer ({hash.slice(0, 8)}…{hash.slice(-6)})
        </a>
      </div>
    );

  return (
    <div className="p-send">
      <h2 className="p-send-h">Send to another wallet</h2>
      <p className="p-body soft">
        Move everything here to a CKB testnet address you control, such as JoyID or Neuron. This browser signs it with your own key; we never hold your coins.
      </p>
      <label className="p-send-field">
        <span className="p-sub">Testnet address (ckt1…)</span>
        <input
          className="p-send-input mono"
          value={to}
          onChange={(e) => {
            setTo(e.target.value);
            setPhase("idle");
            setErr("");
          }}
          placeholder="ckt1q…"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          disabled={phase === "sending"}
        />
      </label>
      {problem && <p className="p-status warn">{problem}</p>}
      {phase === "idle" && (
        <button className="c-btn" disabled={!trimmed || !!problem} onClick={() => setPhase("confirm")}>
          Send {onchain == null ? "everything" : `${ckb(onchain)} CKB`}
        </button>
      )}
      {(phase === "confirm" || phase === "sending") && (
        <div className="p-send-confirm">
          <p className="p-body">
            Send everything in this wallet (minus a tiny network fee) to <span className="mono">{trimmed.slice(0, 12)}…{trimmed.slice(-8)}</span>? Check the address: a blockchain payment can't be undone.
          </p>
          <div className="p-send-row">
            <button className="c-btn" onClick={send} disabled={phase === "sending"}>
              {phase === "sending" ? "Sending…" : "Yes, send it"}
            </button>
            <button className="c-btn ghost" onClick={() => setPhase("idle")} disabled={phase === "sending"}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {err && <p className="p-error-detail">{err}</p>}
    </div>
  );
}
