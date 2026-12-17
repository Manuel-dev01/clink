// /wallet: the player's wallet outside any show. Balance (from the player's own node and the
// chain), address, and cash-out at any time.
import { useEffect, useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { hasKeys } from "../lib/keystore";
import { addrUrl, ckb } from "../lib/format";
import { CashOut } from "./CashOut";
import { SendOut } from "./SendOut";
import { BackupKey, ownKeyHex } from "./BackupKey";
import { RecoverKey } from "./RecoverKey";
import { envProblem, lsGet } from "./env";
import { BusyTab, HubLine, Notice, Shell, Unsupported } from "./ui";
import { useWalletLock, useWalletNode, WALLET_SLOT } from "./useWallet";

/** Whole-number-ish display for big balances: 201.99999226 → "202", 12.5 → "12.5". */
const ckbRound = (shannons: number | string | bigint) => {
  const v = Number(typeof shannons === "string" ? BigInt(shannons) : shannons) / 1e8;
  return v.toLocaleString(undefined, { maximumFractionDigits: 2 });
};

export function WalletApp() {
  const problem = envProblem();
  const [exists, setExists] = useState<boolean | null>(null);
  const lock = useWalletLock(!problem && exists === true);
  useEffect(() => {
    if (problem) return;
    hasKeys(WALLET_SLOT).then(setExists, () => setExists(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const w = useWalletNode(!problem && lock === "held" && exists === true);
  const [onchain, setOnchain] = useState<bigint | null>(null);
  const [copied, setCopied] = useState(false);
  const lastShow = lsGet("gbam-last-show");

  // On-chain balance of the wallet address (grant change, cashed-out winnings).
  useEffect(() => {
    if (!w.wallet || !w.cfg) return;
    const client = new ccc.ClientPublicTestnet({ url: w.cfg.ckbRpcUrl });
    const script = w.wallet.node.lockScript;
    let stop = false;
    const read = () =>
      client
        .getBalance([script])
        .then((b) => !stop && setOnchain(b))
        .catch(() => {});
    read();
    const id = setInterval(read, 15_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [w.wallet, w.cfg]);

  if (problem) return <Unsupported problem={problem} />;
  if (lock === "busy") return <BusyTab />;

  const back = lastShow ? (
    <a className="p-fine-link" href={`/s/${lastShow}`}>
      ← Back to the show
    </a>
  ) : null;

  if (exists === false)
    return (
      <Shell>
        <Notice title="No wallet in this browser yet" actions={back}>
          <p className="p-body">Your Clink! wallet is created the first time you join a show, and lives in this browser only.</p>
          <p className="p-body soft">Scan the QR code on the host's screen to join one.</p>
          <p className="p-body soft">Saved a backup from another browser? Recover it here: send the coins on, or keep playing with it in this browser.</p>
          <RecoverKey canRestore />
        </Notice>
      </Shell>
    );

  if (w.boot === "error")
    return (
      <Shell>
        <Notice
          title="Your wallet couldn't start"
          actions={
            <button className="c-btn" onClick={() => location.reload()}>
              Try again
            </button>
          }
        >
          <p className="p-error-detail">{w.bootError}</p>
          <RecoverKey />
        </Notice>
      </Shell>
    );

  const ch = w.channel;
  const inChannel = ch && ch.state === "ChannelReady" ? ch.local : null;
  return (
    <Shell balance={inChannel ?? undefined}>
      <HubLine hubLink={w.boot === "up" ? w.hubLink : undefined} />
      <section className="p-wallet">
        <h1 className="p-wallet-h">Your wallet</h1>
        <div className="p-balance" data-bot={w.boot === "up" ? "wallet" : undefined}>
          {w.boot !== "up" ? (
            <p className="p-body soft">Starting your wallet… (a few seconds)</p>
          ) : (
            <>
              {/* With a channel open, the headline is what's in it. After a cash-out (no channel), the money is at the
                  address, so that becomes the headline: "No open channel" alone looked like the winnings had vanished. */}
              {ch === undefined || inChannel != null ? (
                <>
                  <div className="p-sub">In your prize channel</div>
                  <div className="serif p-balance-amt">{ch === undefined ? "…" : `${ckb(inChannel)} CKB`}</div>
                  <div className="p-balance-meta">
                    <span>At your address on-chain: {onchain == null ? "…" : `${ckbRound(onchain)} CKB`}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="p-sub">At your address on-chain</div>
                  <div className="serif p-balance-amt">{onchain == null ? "…" : `${ckbRound(onchain)} CKB`}</div>
                  <div className="p-balance-meta">
                    <span>Includes any winnings you cashed out. No prize channel open right now.</span>
                  </div>
                </>
              )}
              <div className="p-addr">
                <span className="mono" title={w.wallet!.node.address}>
                  {w.wallet!.node.address.slice(0, 10)}…{w.wallet!.node.address.slice(-6)}
                </span>
                <button
                  className="c-btn ghost sm"
                  onClick={() =>
                    navigator.clipboard?.writeText(w.wallet!.node.address).then(
                      () => setCopied(true),
                      () => {},
                    )
                  }
                >
                  {copied ? "Copied" : "Copy"}
                </button>
                <a className="c-btn ghost sm" href={addrUrl(w.wallet!.node.address)} target="_blank" rel="noreferrer">
                  Explorer
                </a>
              </div>
            </>
          )}
        </div>
        {w.boot === "up" && <CashOut wallet={w.wallet} channel={ch} setChannel={w.setChannel} hubLink={w.hubLink} />}
        {/* Only with no channel open, so a send can never touch channel funds; and not while a cash-out is still
            settling, or it would send what's at the address now and the closing payout would arrive after it. */}
        {w.boot === "up" && ch !== undefined && (ch === null || ch.state === "Closed") && w.wallet && w.cfg && (
          <SendOut fromAddress={w.wallet.node.address} loadKey={ownKeyHex} expectLock={w.wallet.node.lockScript} ckbRpcUrl={w.cfg.ckbRpcUrl} onchain={onchain} />
        )}
        {w.boot === "up" && w.wallet && <BackupKey address={w.wallet.node.address} />}
        {w.boot === "up" && <RecoverKey ownAddress={w.wallet?.node.address} />}
        <p className="p-fine">Testnet CKB, no cash value. Your wallet, and the address you cash out to, live in this browser only: clearing this site's data deletes both, so back up your key or send your coins to another wallet to keep them.</p>
        {back}
      </section>
    </Shell>
  );
}
