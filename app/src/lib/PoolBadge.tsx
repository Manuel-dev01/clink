import type { EscrowSummary } from "./api";
import { ckb } from "./format";

/**
 * "Prize pool locked" badge, backed by the hold invoices' state on the hub: a tranche counts only
 * once the sponsor's payment is held (invoice Received). Nothing is shown until something is held.
 */
export function PoolBadge({ escrow, big = false }: { escrow: EscrowSummary | undefined; big?: boolean }) {
  if (!escrow || !escrow.tranches) return null;
  const locked = escrow.held + escrow.settled;
  if (escrow.locked)
    return (
      <p className={`pool-badge locked${big ? " big" : ""}`} title={`${escrow.tranches} hold invoices paid by the sponsor and held by the hub until the show ends`}>
        <Lock /> Prize pool locked · {ckb(locked)} CKB
      </p>
    );
  if (locked > 0)
    return (
      <p className={`pool-badge partial${big ? " big" : ""}`}>
        Prize pool locking · {ckb(locked)} / {ckb(escrow.total)} CKB ({escrow.heldCount}/{escrow.tranches})
      </p>
    );
  // Nothing held yet (sponsor hasn't paid, or there is no sponsor): say nothing to players.
  return null;
}

function Lock() {
  return (
    <svg className="lock" viewBox="0 0 16 16" width="1em" height="1em" aria-hidden>
      <rect x="3" y="7" width="10" height="8" rx="1.5" fill="currentColor" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.8" />
    </svg>
  );
}
