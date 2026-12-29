/**
 * Item tiers — the read half of the item-store kernel
 * (`lib/mount-index/item-store.ts` re-exports it): how the Wardrobe, the
 * Inventory and the Atlas read the tiers of a reach, and the one shadowing
 * rule. Kept apart from the writer so a pool does not load it.
 *
 * **A whole-set rewrite never treats "unread" as "gone"** (#186): a reader
 * that rewrites a stored set from a pool consults {@link TierReads.unread}
 * before pruning what the pool could not resolve.
 *
 * Server-only.
 *
 * @module lib/mount-index/item-tiers
 */

import { isUnreadableError } from '@/lib/database/repository-errors';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

/** The four item families. Their realtime topic and log context. */
export type ItemFamilyKind = 'wardrobe' | 'inventory' | 'atlas' | 'disguises';

/** A source the reach could not read, and why. */
export interface UnreadMount {
  mountPointId: string;
  error: string;
}

/** What stands for Quilltap General in `unread` while the setting that holds its id cannot be read. */
export const GENERAL_ID_UNREAD = 'Quilltap General';

/**
 * Quilltap General as the mounts of a {@link TierSpec}: none before it is made.
 * A setting that cannot be read is an unread source, for the caller to join to
 * {@link TierReads.unread}: what the pool cannot resolve may live there.
 */
export async function generalTierMounts(kind: ItemFamilyKind): Promise<{ mountPointIds: string[]; unread: UnreadMount[] }> {
  try {
    const id = await getGeneralMountPointId();
    return { mountPointIds: id ? [id] : [], unread: [] };
  } catch (error) {
    if (!isUnreadableError(error)) throw error;
    logger.warn('[ItemStore] Could not read which store Quilltap General is; its tier is unread', {
      kind,
      context: kind,
      error: getErrorMessage(error),
    });
    return { mountPointIds: [], unread: [{ mountPointId: GENERAL_ID_UNREAD, error: publicErrorMessage(error) }] };
  }
}

/** What stands for the project tier in `unread` while the chat that names the project cannot be read. */
export const CHAT_PROJECT_UNREAD = "the chat's project";

/**
 * A row that says which stores a tier has (the character's own, the chat's
 * project). One that cannot be read is an unread source under `standsFor`, for
 * the caller to join to {@link TierReads.unread}, and not a tier that is absent.
 */
export async function readTierRow<T>(
  kind: ItemFamilyKind,
  standsFor: string,
  read: () => Promise<T | null>,
): Promise<{ row: T | null; unread: UnreadMount[] }> {
  try {
    return { row: await withStrictRepositoryFailures(read), unread: [] };
  } catch (error) {
    if (!isUnreadableError(error)) throw error;
    logger.warn('[ItemStore] Could not read which stores a tier has; it is unread', {
      kind,
      context: kind,
      standsFor,
      error: getErrorMessage(error),
    });
    return { row: null, unread: [{ mountPointId: standsFor, error: publicErrorMessage(error) }] };
  }
}

/** One tier of a reach: its mounts strongest first, and how to read one. */
export interface TierSpec<R> {
  /** The tier's mounts in the settled within-tier order (`orderMounts`), strongest first. */
  mountPointIds: readonly string[];
  /** Read one mount's records, already tagged with their origin. Throws on failure. */
  read: (mountPointId: string) => Promise<readonly R[]>;
}

/** What {@link readTiers} returns: everything in tier order, strongest first. */
export interface TierReads<R> {
  /** One layer per tier, in the order given; within a layer, strongest mount first. */
  layers: R[][];
  /** The mounts that failed to read, in tier order. */
  unread: UnreadMount[];
  /** Every mount tried, in tier order, strongest first within a tier. */
  consulted: string[];
}

/**
 * Read the tiers of a reach. The tiers are read concurrently, each tier's
 * mounts one after another strongest first; the bookkeeping is joined in tier
 * order after the reads settle, so it never depends on settlement order
 * (#155). Fails soft per mount: a failure is logged at `warn` and noted in
 * `unread`, so a caller that must not guess can tell "this tier is empty"
 * from "this tier was not read".
 */
export async function readTiers<R>(
  kind: ItemFamilyKind,
  tiers: readonly TierSpec<R>[],
): Promise<TierReads<R>> {
  const reads = await Promise.all(
    tiers.map(async (tier) => {
      const records: R[] = [];
      const consulted: string[] = [];
      const unread: UnreadMount[] = [];
      for (const mountPointId of tier.mountPointIds) {
        consulted.push(mountPointId);
        try {
          records.push(...(await tier.read(mountPointId)));
        } catch (error) {
          const message = getErrorMessage(error);
          unread.push({ mountPointId, error: publicErrorMessage(error) });
          logger.warn('[ItemStore] Failed to read a tier mount; skipping it', {
            kind,
            mountPointId,
            context: kind,
            error: message,
          });
        }
      }
      return { records, consulted, unread };
    }),
  );
  return {
    layers: reads.map((read) => read.records),
    unread: reads.flatMap((read) => read.unread),
    consulted: reads.flatMap((read) => read.consulted),
  };
}

/**
 * Shadow layers given strongest first: the first record to claim a key keeps
 * it. Inside a tier the earlier mount wins and across tiers the stronger tier
 * wins — one rule, one spelling. Pure; the order of the result is
 * strongest-first claim order.
 */
export function shadowLayers<R>(
  layers: ReadonlyArray<readonly R[]>,
  keyOf: (record: R) => string,
): { byKey: Map<string, R>; shadowedCount: number } {
  const byKey = new Map<string, R>();
  let shadowedCount = 0;
  for (const layer of layers) {
    for (const record of layer) {
      const key = keyOf(record);
      if (byKey.has(key)) {
        shadowedCount++;
        continue;
      }
      byKey.set(key, record);
    }
  }
  return { byKey, shadowedCount };
}

