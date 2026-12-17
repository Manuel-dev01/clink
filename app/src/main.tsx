import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./theme.css";
import "./styles.css";
// Page stylesheets (one bundle; each page owns its file).
import "./player/player.css";
import "./host/host.css";
import "./screen/screen.css";
import "./proof/proof.css";
import "./landing/landing.css";
import "./sponsor/sponsor.css";
import { LandingApp } from "./landing/LandingApp";

// Every page but the landing is loaded on demand, so "/" never downloads the 17 MB wallet (fiber-js).
const PlayerApp = lazy(() => import("./player/PlayerApp").then((m) => ({ default: m.PlayerApp })));
const WalletApp = lazy(() => import("./player/WalletApp").then((m) => ({ default: m.WalletApp })));
const HostApp = lazy(() => import("./host/HostApp").then((m) => ({ default: m.HostApp })));
const ScreenApp = lazy(() => import("./screen/ScreenApp").then((m) => ({ default: m.ScreenApp })));
const ProofApp = lazy(() => import("./proof/ProofApp").then((m) => ({ default: m.ProofApp })));
const SponsorApp = lazy(() => import("./sponsor/SponsorApp").then((m) => ({ default: m.SponsorApp })));

// Routes: / (landing), /s/:showId (player), /wallet (player's wallet, cash-out), /host, /screen/:showId, /proof/:showId, /sponsor/:showId (read-only escrow view)
const TITLES: Record<string, string> = { s: "Join the show", wallet: "Your wallet", host: "Host a show", screen: "Big screen", proof: "Show receipts", sponsor: "Prize pool" };

function route() {
  const [, a, b] = location.pathname.split("/");
  if (TITLES[a]) document.title = `${TITLES[a]} · Clink!`;
  if (a === "s" && b) return <PlayerApp showId={b} />;
  if (a === "wallet") return <WalletApp />;
  if (a === "host") return <HostApp />;
  if (a === "screen" && b) return <ScreenApp showId={b} />;
  if (a === "proof" && b) return <ProofApp showId={b} />;
  if (a === "sponsor" && b) return <SponsorApp showId={b} />;
  return <LandingApp />;
}

function Loading() {
  return (
    <div className="page-loading" role="status">
      <span className="c-wordmark">Clink!</span>
      <span>Loading…</span>
    </div>
  );
}

if (!crossOriginIsolated) console.warn("Clink!: page is not cross-origin isolated; the player wallet will not start.");
createRoot(document.getElementById("root")!).render(<Suspense fallback={<Loading />}>{route()}</Suspense>);
