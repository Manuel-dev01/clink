// "Recover coins from a backup key": works in any browser, with or without a Clink! wallet of its own.
// The player picks a backup file (and types its password) or pastes a key saved with "Back up your wallet
// key"; the page shows the address it controls and its balance. From there they can send everything to an
// address they choose, or, in a browser that has no wallet yet, make it this browser's wallet so they can
// keep playing. The key stays in this component's memory only and is never sent to our server; it never
// replaces an existing wallet here, so an open prize channel can't be affected.
import { useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { getJson, type AppConfig } from "../lib/api";
import { openBackup, parseBackup, type BackupFile } from "../lib/backup";
import { addrUrl, ckb } from "../lib/format";
import { restoreCkbKey } from "../lib/keystore";
import { MIN_SEND, SendOut } from "./SendOut";
import { WALLET_SLOT } from "./useWallet";

const KEY_RE = /^(0x)?[0-9a-fA-F]{64}$/;

interface Found {
  key: string;
  address: string;
  balance: bigint;
  ckbRpcUrl: string;
}

/** `canRestore`: this browser has no wallet, so the key may become its wallet. */
export function RecoverKey({ ownAddress, canRestore = false }: { ownAddress?: string; canRestore?: boolean }) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [file, setFile] = useState<BackupFile | null>(null);
  const [fileName, setFileName] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [restoring, setRestoring] = useState(false);

  const raw = input.trim();
  const pastedFile = raw.startsWith("{") ? parseBackup(raw) : null;
  const backup = file ?? pastedFile;
  const bad = !backup && raw !== "" && !KEY_RE.test(raw);
  const ready = backup ? pw.length > 0 : raw !== "" && !bad;

  const close = () => {
    setOpen(false);
    setInput("");
    setFile(null);
    setFileName("");
    setPw("");
    setFound(null);
    setErr("");
  };

  const pick = async (f: File | undefined) => {
    setErr("");
    if (!f) return;
    const parsed = parseBackup(await f.text());
    if (!parsed) {
      setFile(null);
      setFileName("");
      setErr("That file isn't a Clink! wallet backup.");
      return;
    }
    setFile(parsed);
    setFileName(f.name);
    setInput("");
  };

  const check = async () => {
    setErr("");
    setBusy(true);
    try {
      let hex = raw;
      if (backup) {
        hex = await openBackup(backup, pw);
        if (!KEY_RE.test(hex)) throw new Error("That backup file is damaged.");
      }
      const cfg = await getJson<AppConfig>("/api/config");
      const client = new ccc.ClientPublicTestnet({ url: cfg.ckbRpcUrl });
      const key = (hex.startsWith("0x") ? hex : `0x${hex}`).toLowerCase();
      const signer = new ccc.SignerCkbPrivateKey(client, key);
      const address = await signer.getRecommendedAddress();
      if (backup && backup.address !== address) throw new Error("That backup file is damaged: its key doesn't match its address.");
      const { script } = await signer.getRecommendedAddressObj();
      const balance = await client.getBalance([script]);
      setFound({ key, address, balance, ckbRpcUrl: cfg.ckbRpcUrl });
      setPw("");
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!found) return;
    setErr("");
    setRestoring(true);
    try {
      await restoreCkbKey(WALLET_SLOT, found.key);
      location.reload(); // the wallet page now starts the restored wallet
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setRestoring(false);
    }
  };

  if (!open)
    return (
      <button className="c-btn ghost" onClick={() => setOpen(true)}>
        Recover coins from a backup key
      </button>
    );

  return (
    <div className="p-send" data-bot="recover">
      <h2 className="p-send-h">Recover coins from a backup key</h2>
      {!found ? (
        <>
          <p className="p-body soft">
            Pick the backup file you downloaded, or paste a key you copied. It stays on this page and is never sent to our server.
          </p>
          <label className="c-btn ghost p-file">
            {fileName ? `File: ${fileName}` : "Choose backup file"}
            <input type="file" accept=".json,application/json" onChange={(e) => pick(e.target.files?.[0])} disabled={busy} />
          </label>
          {backup ? (
            <input
              className="p-send-input"
              type="password"
              autoComplete="current-password"
              placeholder="The file's password"
              value={pw}
              onChange={(e) => (setPw(e.target.value), setErr(""))}
              aria-label="Backup file password"
              disabled={busy}
            />
          ) : (
            <label className="p-send-field">
              <span className="p-sub">Or paste a key (0x…)</span>
              <textarea
                className="p-send-input p-key mono"
                rows={3}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  setErr("");
                }}
                placeholder="0x…"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                disabled={busy}
              />
            </label>
          )}
          {bad && <p className="p-status warn">A backup key is 64 letters and numbers (0–9, a–f), usually starting with 0x.</p>}
          <div className="p-send-row">
            <button className="c-btn" disabled={!ready || busy} onClick={check}>
              {busy ? (backup ? "Unlocking…" : "Checking…") : "Find my coins"}
            </button>
            <button className="c-btn ghost" onClick={close} disabled={busy}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="p-balance-meta">
            <span>
              This key controls{" "}
              <a className="p-fine-link" href={addrUrl(found.address)} target="_blank" rel="noreferrer">
                {found.address.slice(0, 10)}…{found.address.slice(-6)}
              </a>
              , which holds <strong>{ckb(found.balance)} CKB</strong>.
            </span>
          </div>
          {found.address === ownAddress && <p className="p-body soft">That's the wallet in this browser. You can also send from it above.</p>}
          {canRestore && (
            <div className="p-send-confirm" data-bot="restore">
              <p className="p-body">
                <strong>Keep playing with it:</strong> make this key this browser's Clink! wallet. Your coins stay at the same address, and your next show starts from them. Use a backup in one browser at a time.
              </p>
              <button className="c-btn" onClick={restore} disabled={restoring}>
                {restoring ? "Restoring…" : "Use as this browser's wallet"}
              </button>
            </div>
          )}
          {found.balance < MIN_SEND ? (
            <p className="p-body soft">
              There's nothing to send from this address: a transfer needs at least 62 CKB. If a prize channel was still open, its winnings reach this address only when the channel is closed.
            </p>
          ) : (
            <SendOut
              fromAddress={found.address}
              loadKey={async () => found.key}
              ckbRpcUrl={found.ckbRpcUrl}
              onchain={found.balance}
              intro={canRestore ? "Or send everything at this address to a CKB testnet wallet you use, such as JoyID or Neuron." : "Send everything at this address to a CKB testnet wallet you use, such as JoyID or Neuron."}
            />
          )}
          <button className="c-btn ghost" onClick={close}>
            Done
          </button>
        </>
      )}
      {err && <p className="p-error-detail">{err}</p>}
    </div>
  );
}
