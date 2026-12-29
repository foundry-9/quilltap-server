/**
 * Rolling a character back (or forward) to an outfit they wore earlier in a
 * chat — the one rollback implementation. The `wardrobe_rollback` tool and
 * `?action=wardrobe-rollback` are thin callers.
 *
 * 1. Resolve the target entry (default: one before the cursor).
 * 2. Filter stale items: an id that no longer resolves, or resolves archived,
 *    is left off — unless it is archived and *currently worn in that slot*,
 *    since leaving it where it is puts nothing on (bug 191 stays true). While
 *    part of the reach is unread, an id that does not resolve may live there,
 *    so it goes back on and is reported as `unverified`: "unread" is never
 *    "gone" (the Inventory's `heldForUnreadTiers` does the same).
 * 3. One `commitEquippedOutfit`, the `set_all` shape, so the wear ledger
 *    credits whatever goes back on.
 * 4. `notifyWardrobeChanged` with a cursor intent: the avatar refresh, Aurora's
 *    announcement, and the history cursor move instead of an append.
 *
 * Server-only.
 *
 * Design of record: docs/developer/features/complete/wardrobe-outfit-history.md §5
 *
 * @module wardrobe/history/rollback
 */

import { readOr } from '@/lib/database/repositories/read-or';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { EquipSource } from '@/lib/database/repositories/wardrobe-wear.repository';
import { bySlot, makeEmptyEquippedSlots, type EquippedSlots } from '@/lib/schemas/wardrobe.types';
import { notifyWardrobeChanged, type OutfitChangeContext } from '@/lib/wardrobe/outfit-change-effects';
import type { WearablePool } from '@/lib/wardrobe/pool';

export interface RollbackInput {
  chatId: string;
  /** The caller's pool: `loadToolPool`, or `loadWearablePool(..., { operator: true })`. */
  pool: WearablePool;
  /** Absolute entry index; default = current - 1. */
  index?: number;
  /** Provenance plus the turn containers, if any. `characterId` is whose outfit rolls back. */
  context: Omit<OutfitChangeContext, 'historyIntent'>;
  /** The ledger's EquipSource for the commit. */
  source: Extract<EquipSource, 'ui' | 'tool'>;
  /** Whether Aurora announces the change (default) — a disguise coming off may say nothing. */
  announce?: 'change' | 'none';
}

export interface RollbackSkippedItem {
  itemId: string;
  title: string | null;
  reason: 'archived' | 'missing';
}

export type RollbackOutcome =
  | {
      ok: true;
      previousIndex: number;
      restoredIndex: number;
      /** What was actually written (stale items removed). */
      slots: EquippedSlots;
      skipped: RollbackSkippedItem[];
      /** Put back on although they were not found, because part of the reach could not be read. */
      unverified: string[];
    }
  | {
      ok: false;
      reason: 'no_history' | 'at_first' | 'out_of_range' | 'already_current';
      message: string;
    };

type RollbackRepos = Pick<RepositoryContainer, 'wardrobeHistory' | 'wardrobeWear' | 'chats' | 'characters'>;

const CONTEXT = 'wardrobe.history.rollback';

async function characterName(repos: RollbackRepos, characterId: string): Promise<string> {
  const row = await readOr(null, () => repos.characters.findByIdRaw(characterId), 'the refusal does not name the character');
  return row?.name || 'This character';
}

/**
 * Keep each id the pool can still put on; keep an archived id already worn in
 * the same slot; keep an unknown id while the pool has unread sources, noted in
 * `unverified`; drop the rest into `skipped`. Pure; exported for tests.
 */
export function filterStaleItems(
  pool: WearablePool,
  target: EquippedSlots,
  live: EquippedSlots,
): { slots: EquippedSlots; skipped: RollbackSkippedItem[]; unverified: string[] } {
  const skipped = new Map<string, RollbackSkippedItem>();
  const unverified = new Set<string>();
  const slots = bySlot((slot) =>
    (target[slot] ?? []).filter((itemId) => {
      const item = pool.get(itemId);
      if (!item && pool.unread.length > 0) {
        unverified.add(itemId);
        return true;
      }
      if (!item) {
        if (!skipped.has(itemId)) skipped.set(itemId, { itemId, title: null, reason: 'missing' });
        return false;
      }
      if (!item.archivedAt) return true;
      if ((live[slot] ?? []).includes(itemId)) return true;
      if (!skipped.has(itemId)) skipped.set(itemId, { itemId, title: item.title, reason: 'archived' });
      return false;
    }),
  );
  return { slots, skipped: Array.from(skipped.values()), unverified: Array.from(unverified) };
}

export async function rollbackWardrobe(
  repos: RepositoryContainer,
  input: RollbackInput,
  sourceContext: string = CONTEXT,
): Promise<RollbackOutcome> {
  const { chatId, pool, context, source } = input;
  const characterId = context.characterId;

  const entries = await repos.wardrobeHistory.findEntries(chatId, characterId);
  if (entries.length === 0) {
    return {
      ok: false,
      reason: 'no_history',
      message: `No outfit history yet for ${await characterName(repos, characterId)} in this chat.`,
    };
  }

  const current = entries.find((entry) => entry.isCurrent) ?? entries[entries.length - 1];
  const max = entries[entries.length - 1].entryIndex;
  const targetIndex = input.index ?? current.entryIndex - 1;

  if (input.index === undefined && current.entryIndex === 0) {
    return {
      ok: false,
      reason: 'at_first',
      message: `${await characterName(repos, characterId)} is already in the first outfit of this chat (0); there is nothing earlier to return to.`,
    };
  }
  if (targetIndex < 0 || targetIndex > max) {
    return {
      ok: false,
      reason: 'out_of_range',
      message: `There is no outfit ${targetIndex}; this chat's outfits are numbered 0 to ${max}.`,
    };
  }
  if (targetIndex === current.entryIndex) {
    return {
      ok: false,
      reason: 'already_current',
      message: `${await characterName(repos, characterId)} is already wearing outfit ${targetIndex}.`,
    };
  }

  const target = entries.find((entry) => entry.entryIndex === targetIndex)!;
  const live = (await repos.chats.getEquippedOutfitForCharacter(chatId, characterId)) ?? makeEmptyEquippedSlots();
  const { slots, skipped, unverified } = filterStaleItems(pool, target.slots, live);

  for (const item of skipped) {
    logger.info('Rollback left a stale item off', {
      context: sourceContext,
      chatId,
      characterId,
      targetIndex,
      itemId: item.itemId,
      reason: item.reason,
    });
  }

  if (unverified.length > 0) {
    logger.warn('Rollback put items back on without finding them; part of the wardrobe could not be read', {
      context: sourceContext,
      chatId,
      characterId,
      targetIndex,
      itemIds: unverified,
      unread: pool.unread,
    });
  }

  await repos.wardrobeWear.commitEquippedOutfit({
    chatId,
    characterId,
    nextSlots: slots,
    wornBundles: [],
    source,
  });

  await notifyWardrobeChanged(
    repos,
    { ...context, historyIntent: { kind: 'cursor', index: targetIndex } },
    sourceContext,
    { announce: input.announce ?? 'change' },
  );

  logger.debug('Rolled a wardrobe back', {
    context: sourceContext,
    chatId,
    characterId,
    previousIndex: current.entryIndex,
    restoredIndex: targetIndex,
    skipped: skipped.length,
    unverified: unverified.length,
    provenance: context.provenance.source,
  });

  return { ok: true, previousIndex: current.entryIndex, restoredIndex: targetIndex, slots, skipped, unverified };
}
