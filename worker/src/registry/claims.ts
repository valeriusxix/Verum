/**
 * Who holds a contract when several projects list it (owner decision, 21 Nov 2026). Pure.
 *
 *  1. Nobody tracks it yet -> the registrant gets it (if it's a contract at all).
 *  2. Held by an unclaimed (pre-indexed) project, or by a claim on another registry network
 *     -> it yields to the registrant.
 *  3. Held by a claimed project -> it moves only if the registrant's owner created it, or holds a
 *     creator-signed ownership proof for it. Otherwise it stays and the registrant's claim is
 *     shown as pending, "held by" the holder.
 */

export interface ClaimContext {
  /** The registrant's project. */
  projectId: number;
  owner: string | null;
  /** Existing `contracts` row, or null if Verum doesn't track the address yet. */
  current: {
    projectId: number | null;
    creator: string | null;
    holderClaimed: boolean;
  } | null;
  /** The registrant holds a valid creator signature for this contract (and current owner). */
  hasProof: boolean;
}

export type ClaimDecision =
  | { action: 'track' } // new contract: create the row for this project
  | { action: 'keep' } // already this project's
  | { action: 'move'; from: number | null } // take it from an unclaimed / untracked holder or by creator right
  | { action: 'held'; by: number }; // stays with a claimed holder

export const decideClaim = (c: ClaimContext): ClaimDecision => {
  if (!c.current) return { action: 'track' };
  if (c.current.projectId === c.projectId) return { action: 'keep' };
  if (c.current.projectId === null || !c.current.holderClaimed) return { action: 'move', from: c.current.projectId };
  const createdIt = c.owner !== null && c.current.creator !== null && c.current.creator === c.owner;
  if (createdIt || c.hasProof) return { action: 'move', from: c.current.projectId };
  return { action: 'held', by: c.current.projectId };
};
