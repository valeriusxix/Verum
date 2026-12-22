/**
 * Who holds a contract when several projects list it. Pure.
 *
 * Rule (owner decision 16 Dec 2026, replacing the 21 Nov rule under which an unclaimed page yielded
 * to anyone): a contract moves into a registering project only if that project's owner
 *   (a) deployed it (explorer creator = owner), or
 *   (b) is its current on-chain `owner()` (the deployer handed it over, e.g. Ownable.transferOwnership), or
 *   (c) holds a creator-signed ownership proof for this project and owner.
 * This applies to pre-indexed (unclaimed) pages, unassigned contracts and claimed projects alike.
 * Otherwise the contract stays where it is and the registrant's claim is shown as pending.
 *
 * When two claimed projects both qualify, the stronger claim holds it (`claimRank`, 22 Dec 2026
 * review): the wallet in control now beats a deployer that handed the contract over, and equal claims
 * leave the contract where it is. So the holder is settled, never swapped back and forth.
 *
 * A contract Verum doesn't track yet is tracked for the registrant (it isn't anyone's page yet);
 * it shows as an "unverified claim" until (a), (b) or (c) holds.
 */

import { CLAIM_RANK, claimRank, qualifiesForContract } from '@verum/shared';

export { qualifiesForContract };

export interface ClaimContext {
  /** The registrant's project. */
  projectId: number;
  owner: string | null;
  /** Existing `contracts` row, or null if Verum doesn't track the address yet. */
  current: {
    projectId: number | null;
    creator: string | null;
    /** The holder is claimed on this registry. Pre-indexed pages and unassigned contracts have no claim to defend. */
    holderClaimed: boolean;
    holderOwner?: string | null;
    /** The holder has a valid creator signature for this contract (and its current owner). */
    holderHasProof?: boolean;
    /** The contract's on-chain `owner()`, lowercase, if known. */
    onchainOwner?: string | null;
  } | null;
  /** The registrant holds a valid creator signature for this contract (and current owner). */
  hasProof: boolean;
}

export type ClaimDecision =
  | { action: 'track' } // new contract: create the row for this project
  | { action: 'keep' } // already this project's
  | { action: 'move'; from: number | null } // the registrant's claim is stronger than the holder's
  | { action: 'held'; by: number | null }; // stays with its holder (null: unassigned)

export const decideClaim = (c: ClaimContext): ClaimDecision => {
  if (!c.current) return { action: 'track' };
  if (c.current.projectId === c.projectId) return { action: 'keep' };
  const holder = c.current.holderClaimed
    ? claimRank(c.current.holderOwner ?? null, c.current, c.current.holderHasProof ?? false)
    : CLAIM_RANK.none;
  if (claimRank(c.owner, c.current, c.hasProof) > holder) return { action: 'move', from: c.current.projectId };
  return { action: 'held', by: c.current.projectId };
};
