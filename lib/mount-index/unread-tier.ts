/**
 * Unread tiers — how the reach says which stores it could not list.
 *
 * A walk over the tiers reads memberships, pointers and links before it reads a
 * file. When one of those reads fails, the tier is not empty: nobody knows what
 * is in it. The walk goes on with what it has and carries an {@link UnreadTier}
 * beside it, down to the pools (`item-tiers.ts` joins it to the mounts whose
 * files could not be read).
 *
 * **"Unread" is never "gone".** A caller that picks a tier, lets one tier
 * shadow another for a write, or rewrites a whole set asks
 * {@link requireWholeReach}, or keeps what it cannot judge
 * (`heldForUnreadTiers`, `filterStaleItems`). A listing goes on and passes
 * `unread` along. `__tests__/unit/lib/mount-index/reach-chokepoint.test.ts`
 * fails on a caller that does neither.
 *
 * Server-only.
 *
 * @module lib/mount-index/unread-tier
 */

import { loggedUnreadable } from '@/lib/database/log-unreadable';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { isDatabaseUnavailableError, isUnreadableError, UnreadableError } from '@/lib/database/repository-errors';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { publicErrorMessage } from '@/lib/public-error-text';

/** A tier whose stores, or some of them, could not be listed. */
export interface UnreadTier {
  tier: 'character' | 'participant' | 'group' | 'project' | 'general';
  /** The character, group or project whose stores could not be listed; null for General, or when it is not known. */
  ownerId: string | null;
  /** Why, in words a person may see. */
  error: string;
}

/** A store whose files could not be read, and why. */
export interface UnreadMount {
  mountPointId: string;
  error: string;
}

/** What a pool may be missing: the files of a store, or a tier whose stores could not be listed. */
export type UnreadSource = UnreadMount | UnreadTier;

/** The stores of one tier, strongest first, and what of the tier could not be listed. */
export interface TierMounts {
  mountPointIds: string[];
  unread: UnreadTier[];
}

/** A tier that is known to be empty: no project, say. */
export const noMounts = (): TierMounts => ({ mountPointIds: [], unread: [] });

/**
 * Make one read on the way to a tier. When the database cannot answer, or the
 * row is damaged, the tier is added to `unread` and the answer is undefined; a
 * finder that would answer empty for that is made to say so. Any other error is
 * thrown as it is: it is a mistake in our own code.
 */
export async function readForTier<T>(
  unread: UnreadTier[],
  of: Pick<UnreadTier, 'tier' | 'ownerId'>,
  read: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await withStrictRepositoryFailures(read);
  } catch (error) {
    if (!isUnreadableError(error) && !isDatabaseUnavailableError(error)) throw error;
    logger.warn('[Reach] A tier could not be listed whole; it is unread, not empty', {
      tier: of.tier,
      ownerId: of.ownerId,
      error: getErrorMessage(error),
    });
    unread.push({ tier: of.tier, ownerId: of.ownerId, error: publicErrorMessage(error) });
    return undefined;
  }
}

const TIER_NAMES: Record<UnreadTier['tier'], string> = {
  character: "the character's own store",
  participant: "another character's store",
  group: "the groups' stores",
  project: "the project's stores",
  general: 'Quilltap General',
};

/** A tier as a message names it ("the project's stores"). */
export const unreadTierName = ({ tier }: Pick<UnreadTier, 'tier'>): string => TIER_NAMES[tier];

/** What is unread, each named once, for a sentence. A store is not named: its id says nothing to a reader. */
const unreadNames = (unread: readonly UnreadSource[]): string =>
  Array.from(new Set(unread.map((source) => ('tier' in source ? unreadTierName(source) : 'the files of a store')))).join(', ');

/** An act needed every tier of a reach, and one could not be listed. Asking again may do. */
export class ReachUnreadableError extends UnreadableError {
  readonly code = 'READ_FAILED' as const;

  constructor(
    /** What was not done, as the message names it ("move the item"). */
    readonly act: string,
    readonly unread: readonly UnreadSource[],
  ) {
    super(`Could not ${act}: ${unreadNames(unread)} could not be read just now. Nothing was changed; try again in a moment.`);
    this.name = 'ReachUnreadableError';
  }
}

/**
 * The reach, or a {@link ReachUnreadableError} when any of it is unread: for an
 * act that would otherwise take what it could not read for what is not there.
 *
 * @param act what is refused, as the sentence "Could not …" goes on
 */
export function requireWholeReach<R extends { unread: readonly UnreadSource[] }>(reach: R, act: string): R {
  if (reach.unread.length === 0) return reach;
  throw loggedUnreadable(new ReachUnreadableError(act, reach.unread), '[Reach] Refused: the reach could not be read whole', {
    act,
    unread: reach.unread,
  });
}
