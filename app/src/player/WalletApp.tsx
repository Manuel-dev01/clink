// /wallet: the player's wallet outside any show. Balance (from the player's own node and the
// chain), address, and cash-out at any time.
import { useEffect, useState } from "react";
import { ccc } from "@ckb-ccc/core";
import { hasKeys } from "../lib/keystore";
import { addrUrl, ckb } from "../lib/format";
import { CashOut } from "./CashOut";
import { envProblem, lsGet } from "./env";
import { BusyTab, HubLine, Shell, Unsupported } from "./ui";
import { useWalletLock, useWalletNode, WALLET_SLOT } from "./useWallet";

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

  const back = lastShow ? <a href={`/s/${lastShow}`}>← Back to the show</a> : null;

  if (exists === false)
    return (
      <Shell>
        <div className="card center">
          <h2>No wallet in this browser yet</h2>
          <p>Your Clink! wallet is created the first time you join a show, and lives in this browser only.</p>
          <p className="fine">Scan the QR code on the host's screen to join one. {back}</p>
        </div>
      </Shell>
    );

  if (w.boot === "error")
    return (
      <Shell>
        <div className="card center">
          <h2>Your wallet couldn't start</h2>
          <p className="err">{w.bootError}</p>
          <button onClick={() => location.reload()}>Try again</button>
        </div>
      </Shell>
    );

  const ch = w.channel;
  return (
    <Shell balance={ch?.state === "ChannelReady" ? ch.local : undefined}>
      <HubLine hubLink={w.boot === "up" ? w.hubLink : undefined} />
      <div className="card">
        <h2>Your wallet</h2>
        {w.boot !== "up" ? (
          <p className="fine">Starting your wallet… (a few seconds)</p>
        ) : (
          <>
            <dl className="kv">
              <dt>In your prize channel</dt>
              <dd>{ch === undefined ? "…" : ch && ch.state === "ChannelReady" ? `${ckb(ch.local)} CKB` : "no open channel"}</dd>
              <dt>On-chain balance</dt>
              <dd>{onchain == null ? "…" : `${ckb(onchain)} CKB`}</dd>
              <dt>Address (testnet)</dt>
              <dd className="mono break">
                {w.wallet!.node.address}{" "}
                <button
                  className="link"
                  onClick={() =>
                    navigator.clipboard?.writeText(w.wallet!.node.address).then(
                      () => setCopied(true),
                      () => {},
                    )
                  }
                >
                  {copied ? "copied" : "copy"}
                </button>{" "}
                <a href={addrUrl(w.wallet!.node.address)} target="_blank" rel="noreferrer">
                  explorer
                </a>
              </dd>
            </dl>
            <CashOut wallet={w.wallet} channel={ch} setChannel={w.setChannel} hubLink={w.hubLink} />
          </>
        )}
        <p className="fine">
          Testnet CKB, no money value. The wallet's keys live only in this browser: clearing this site's data loses them.
        </p>
        {back && <p className="fine">{back}</p>}
      </div>
    </Shell>
  );
}
