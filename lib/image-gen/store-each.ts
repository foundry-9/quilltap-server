/**
 * Storing the pictures one provider call answered.
 *
 * The call is paid for as a whole, and its pictures fail one at a time: an
 * entry can come back with no data, and a write can fail. {@link storeEachPicture}
 * stores what it can and says how many it could not. It is the one place where
 * a batch of pictures can succeed in part; every path that stores more than
 * one calls it, and tells whoever asked the `failed` count.
 *
 * @module image-gen/store-each
 */

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';

const LOG_CONTEXT = 'image-gen.store-each';

/** The provider sent no picture, or an entry with nothing in it. */
export class NoPicturesError extends Error {
  constructor() {
    super('The provider answered with no pictures.');
    this.name = 'NoPicturesError';
  }
}

export interface StoredPictures<T> {
  /** What was stored, in the provider's order. */
  stored: T[];
  /** How many of the pictures could not be. */
  failed: number;
  /**
   * What to say when nothing was stored: the first failure that was more than
   * an empty picture, else a {@link NoPicturesError}. Absent when there is
   * nothing to say: every picture was stored.
   */
  reason?: unknown;
}

/**
 * Store each picture with `store`, which throws for one it cannot (a
 * {@link NoPicturesError} for one with no data). Never throws itself: a caller
 * with an empty `stored` answers `reason`.
 */
export async function storeEachPicture<Picture, Stored>(
  pictures: readonly Picture[] | null | undefined,
  store: (picture: Picture, index: number) => Promise<Stored>,
): Promise<StoredPictures<Stored>> {
  const given = pictures ?? [];
  const outcomes = await Promise.allSettled(given.map(async (picture, index) => store(picture, index)));

  const stored: Stored[] = [];
  const reasons: unknown[] = [];
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      stored.push(outcome.value);
      return;
    }
    reasons.push(outcome.reason);
    logger.warn('[StoreEachPicture] A generated picture was not stored', {
      context: LOG_CONTEXT,
      index,
      of: given.length,
      empty: outcome.reason instanceof NoPicturesError,
      error: getErrorMessage(outcome.reason),
    });
  });
  logger.debug('[StoreEachPicture] Stored the pictures of one answer', {
    context: LOG_CONTEXT,
    given: given.length,
    stored: stored.length,
    failed: reasons.length,
  });

  if (given.length > 0 && reasons.length === 0) return { stored, failed: 0 };
  const reason = reasons.find((each) => !(each instanceof NoPicturesError)) ?? reasons[0] ?? new NoPicturesError();
  return { stored, failed: reasons.length, reason };
}
