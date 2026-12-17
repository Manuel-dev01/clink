// How much CKB the sponsor's browser wallet needs on-chain to carry the prize pool in a channel to
// the show's hub. Every term is a constant fnn v0.10.1 enforces or one we measured; no guesses.
//
//   funding  = max(pool, hub accept min) + opener reserve        (the open_channel funding_amount)
//   on-chain = funding + change cell + fee headroom              (what the wallet must hold first)
//
// - Opener reserve: fnn takes it out of the opener's own funding_amount
//   (channel.rs get_funding_and_reserved_amount → reserved_capacity = occupied capacity of the
//   closing cell, lock args padded to the 58-byte commitment-lock args, + DEFAULT_MIN_SHUTDOWN_FEE):
//   8 + 32 + 1 + 58 = 99 CKB + 1 CKB = 100 CKB for a secp256k1 wallet. Passed in from
//   lib/fiberNode.ts RESERVE_CKB (same formula; ARCHITECTURE.md §9.1). What is left after it is the
//   channel's spendable local balance (the VPS / local sponsor channels: 3,000 funded, 2,900 spendable).
// - Hub accept min: the hub auto-accepts an inbound open only if the OpenChannel funding_amount,
//   which is the opener's funding MINUS its reserve, is >= its open_channel_auto_accept_min_ckb_funding_amount
//   (network.rs:1776-1778 at v0.10.1; ARCHITECTURE.md §9.2). Read live from the hub's node_info via
//   /api/config; fnn's default (100 CKB, SPIKES.md S6) when the server doesn't report it.
// - Change cell: the funding tx must leave a change cell, and a secp256k1 cell occupies
//   8 + 32 + 1 + 20 = 61 bytes = 61 CKB. With less left over, fnn fails with "can not create change
//   cell" (SPIKES.md S3, the 101 CKB grant).
// - Fee headroom: 1 CKB, as in the player grant (GRANT_CKB 162 = 100 reserve + 61 change + 1,
//   server/src/config.ts). The real funding fee at fnn's default rate is a few thousand shannons.
//
// The 61 CKB change cell stays in the wallet; the reserve comes back when the channel is closed.
export const SHANNONS = 100_000_000;
export const CHANGE_CELL = 61 * SHANNONS;
export const FEE_HEADROOM = 1 * SHANNONS;
/** fnn v0.10.1 default open_channel_auto_accept_min_ckb_funding_amount (the hub runs with it, SPIKES.md S6). */
export const DEFAULT_HUB_ACCEPT_MIN = 100 * SHANNONS;

export interface FundingPlan {
  /** What the channel must carry (shannons). */
  pool: number;
  /** Hub's auto-accept minimum (shannons). */
  acceptMin: number;
  /** Spendable balance the channel will have: max(pool, acceptMin). */
  spendable: number;
  reserve: number;
  /** open_channel funding_amount. */
  funding: number;
  change: number;
  fee: number;
  /** On-chain balance the wallet needs before opening. */
  need: number;
  /** The pool alone is below the hub's minimum, so the channel is bigger than the pool. */
  raisedForAccept: boolean;
}

export function fundingPlan(pool: number, reserve: number, hubAcceptMin: number | null | undefined): FundingPlan {
  const acceptMin = hubAcceptMin ?? DEFAULT_HUB_ACCEPT_MIN;
  const spendable = Math.max(pool, acceptMin);
  const funding = spendable + reserve;
  return {
    pool,
    acceptMin,
    spendable,
    reserve,
    funding,
    change: CHANGE_CELL,
    fee: FEE_HEADROOM,
    need: funding + CHANGE_CELL + FEE_HEADROOM,
    raisedForAccept: spendable > pool,
  };
}
