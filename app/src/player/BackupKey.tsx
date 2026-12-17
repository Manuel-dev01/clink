// "Back up your wallet key": shows the private key that controls this browser wallet's CKB address, and
// saves it as a password-protected file, so the player can still reach their coins after clearing site data
// or losing the device ("Recover coins from a backup key" on /wallet in any browser). The key is read from
// IndexedDB only when the player asks, after a warning, and never leaves the page unencrypted except by Copy.
import { useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { kvGet, type PlayerKeys } from "../lib/keystore";
import { makeBackup } from "../lib/backup";
import { WALLET_SLOT } from "./useWallet";

/** This browser wallet's on-chain key as 0x hex. */
export async function ownKeyHex(): Promise<string> {
  const keys = await kvGet<PlayerKeys>(`keys:${WALLET_SLOT}`);
  if (!keys) throw new Error("This browser's wallet key was not found.");
  return ccc.hexFrom(keys.ckbKey);
}

type Phase = "idle" | "warn" | "shown";

export function BackupKey({ address }: { address: string }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [key, setKey] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const pwProblem = !pw ? "" : pw.length < 8 ? "Use at least 8 characters." : pw2 && pw2 !== pw ? "The two passwords don't match." : "";

  const reveal = async () => {
    setErr("");
    try {
      setKey(await ownKeyHex());
      setPhase("shown");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const hide = () => {
    setKey("");
    setPw("");
    setPw2("");
    setCopied(false);
    setSaved(false);
    setPhase("idle");
  };

  const download = async () => {
    setErr("");
    setSaving(true);
    try {
      const text = await makeBackup(key, address, pw, location.origin);
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `clink-wallet-backup-${address.slice(-6)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setSaved(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-send" data-bot="backup">
      <h2 className="p-send-h">Back up your wallet key</h2>
      <p className="p-body soft">
        Your wallet key lives only in this browser. Save a copy so you can still reach your coins if you clear this site's data or lose this device.
      </p>
      {phase === "idle" && (
        <button className="c-btn ghost" onClick={() => setPhase("warn")}>
          Show my backup key
        </button>
      )}
      {phase === "warn" && (
        <div className="p-send-confirm">
          <p className="p-body">
            Anyone who sees this key can take the coins at your address. Don't share it, post a screenshot of it, or paste it into a site you don't trust.
          </p>
          <div className="p-send-row">
            <button className="c-btn" onClick={reveal}>
              Show it
            </button>
            <button className="c-btn ghost" onClick={hide}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {phase === "shown" && (
        <div className="p-send-confirm">
          <textarea className="p-send-input p-key mono" readOnly value={key} rows={3} spellCheck={false} aria-label="Your wallet key" onFocus={(e) => e.currentTarget.select()} />
          <div className="p-send-row">
            <button
              className="c-btn ghost"
              onClick={() =>
                navigator.clipboard?.writeText(key).then(
                  () => setCopied(true),
                  () => {},
                )
              }
            >
              {copied ? "Copied" : "Copy key"}
            </button>
            <button className="c-btn ghost" onClick={hide}>
              Hide
            </button>
          </div>
          <p className="p-sub">Save it as a password-protected file</p>
          <p className="p-body soft">The file is encrypted in this browser with your password. Keep the password somewhere else: we can't reset it.</p>
          <input className="p-send-input" type="password" autoComplete="new-password" placeholder="Password (8+ characters)" value={pw} onChange={(e) => (setPw(e.target.value), setSaved(false))} aria-label="Backup file password" />
          <input className="p-send-input" type="password" autoComplete="new-password" placeholder="Same password again" value={pw2} onChange={(e) => (setPw2(e.target.value), setSaved(false))} aria-label="Backup file password, again" />
          {pwProblem && <p className="p-status warn">{pwProblem}</p>}
          <button className="c-btn" disabled={!pw || pw !== pw2 || !!pwProblem || saving} onClick={download}>
            {saving ? "Encrypting…" : "Download backup file"}
          </button>
          {saved && <p className="p-body soft">Saved. To use it, open this site's wallet page in any browser and choose "Recover coins from a backup key".</p>}
          <p className="p-body soft">The backup reaches coins at your address on-chain, so cash out at the end of each show.</p>
        </div>
      )}
      {err && <p className="p-error-detail">{err}</p>}
    </div>
  );
}
