import { createRoot } from "react-dom/client";
import "./theme.css";
import "./styles.css";
// Page stylesheets (one bundle; each page owns its file).
import "./player/player.css";
import "./host/host.css";
import "./screen/screen.css";
import "./proof/proof.css";
import "./sponsor/sponsor.css";
import { PlayerApp } from "./player/PlayerApp";
import { WalletApp } from "./player/WalletApp";
import { HostApp } from "./host/HostApp";
import { ScreenApp } from "./screen/ScreenApp";
import { ProofApp } from "./proof/ProofApp";
import { SponsorApp } from "./sponsor/SponsorApp";

// Routes: /s/:showId (player), /wallet (player's wallet, cash-out), /host, /screen/:showId, /proof/:showId
function route() {
  const [, a, b] = location.pathname.split("/");
  if (a === "s" && b) return <PlayerApp showId={b} />;
  if (a === "wallet") return <WalletApp />;
  if (a === "host") return <HostApp />;
  if (a === "screen" && b) return <ScreenApp showId={b} />;
  if (a === "proof" && b) return <ProofApp showId={b} />;
  if (a === "sponsor" && b) return <SponsorApp showId={b} />;
  return (
    <div className="player">
      <main>
        <div className="card center">
          <h1 className="logo">Clink!</h1>
          <p className="lede">Live quiz shows where every right answer is paid about a second later, over Fiber Network.</p>
          <p className="fine">Scan the QR code on the host's screen to join a show.</p>
          <p className="fine">
            <a href="/wallet">Your wallet and cash-out →</a>
          </p>
        </div>
      </main>
    </div>
  );
}

if (!crossOriginIsolated) console.warn("Clink!: page is not cross-origin isolated; the player wallet will not start.");
createRoot(document.getElementById("root")!).render(route());
