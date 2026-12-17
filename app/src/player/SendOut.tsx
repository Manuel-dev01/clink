// "Send to another wallet": moves everything at a CKB address to an address the player owns elsewhere
// (JoyID, Neuron, ...). Signed here, with a key that only this browser sees; no server is involved.
// Used for this browser's own wallet (offered only when no prize channel is open, so channel funds are
// never touched) and by "Recover coins from a backup key", with the key the player pasted.
import { useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { addrUrl, ckb, txUrl } from "../lib/format";

export const MIN_SEND = 62n * 100_000_000n; // a plain output needs 61 CKB, plus room for the fee

type Phase = "idle" | "confirm" | "sending" | "sent";

export function SendOut({
  fromAddress,
  loadKey,
  expectLock,
  ckbRpcUrl,
  onchain,
  intro = "Move everything here to a CKB testnet address you control, such as JoyID or Neuron. This browser signs it with your own key; we never hold your coins.",
}: {
  fromAddress: string;
  /** The private key (0x hex) that controls `fromAddress`; read only when the player confirms. */
  loadKey: () => Promise<string>;
  /** If set, refuse to sign unless the key's address uses exactly this lock. */
  expectLock?: ccc.ScriptLike;
  ckbRpcUrl: string;
  onchain: bigint | null;
  intro?: string;
}) {
  const [to, setTo] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [err, setErr] = useState("");
  const [hash, setHash] = useState("");

  const trimmed = to.trim();
  const problem = (() => {
    if (!trimmed) return "";
    if (trimmed.startsWith("ckb1")) return "That's a mainnet address. Clink! runs on testnet: use a testnet address (it starts with ckt1).";
    if (!trimmed.startsWith("ckt1")) return "A CKB testnet address starts with ckt1.";
    if (trimmed === fromAddress) return "That's the address you're sending from.";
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
      const signer = new ccc.SignerCkbPrivateKey(client, await loadKey());
      // Refuse unless this key really controls the address the page shows.
      const own = (await signer.getRecommendedAddressObj()).script;
      const want = expectLock ? ccc.Script.from(expectLock) : (await ccc.Address.fromString(fromAddress, client)).script;
      if (!own.eq(want)) throw new Error("This key doesn't match the address, so nothing was sent.");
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
          Everything at this address is on its way to{" "}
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
      <p className="p-body soft">{intro}</p>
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
            Send everything at this address (minus a tiny network fee) to <span className="mono">{trimmed.slice(0, 12)}…{trimmed.slice(-8)}</span>? Check the address: a blockchain payment can't be undone.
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
