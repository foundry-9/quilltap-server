/**
 * Rendering an outfit-history entry: its slots resolved against a character's
 * wearable pool, stale ids marked rather than dropped, and a one-line summary.
 * Shared by the `wardrobe_history` tool and `?action=wardrobe-history`.
 *
 * Entries store dissolved leaves; a legacy whole-composite id resolves to the
 * composite's own title. No I/O: the caller loads the pool once.
 *
 * Server-only (the pool type pulls in server modules).
 *
 * @module wardrobe/history/describe-entry
 */

import { bySlot } from '@/lib/schemas/wardrobe.types';
import type { EquippedSlots, WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type { WardrobeHistorySource } from '@/lib/schemas/chat-wardrobe-history.types';
import { describeOutfit } from '@/lib/wardrobe/outfit-description';
import type { WearablePool } from '@/lib/wardrobe/pool';

/** One id in an entry's slot, as the pool sees it now. */
export interface HistorySlotItem {
  itemId: string;
  title: string | null;
  archived: boolean;
  /** True when it is nowhere in the reach, and all of the reach was read. */
  missing: boolean;
  /** Set when it was not found and part of the reach could not be read: it may be there. */
  unread?: true;
}

export type HistorySlots = Record<WardrobeItemType, HistorySlotItem[]>;

/**
 * Resolve each stored id against the pool. Archived items still resolve; absent
 * ones are `missing`, or `unread` while the pool could not read all of the reach.
 */
export function resolveHistorySlots(pool: WearablePool, slots: EquippedSlots): HistorySlots {
  return bySlot((slot) =>
    (slots[slot] ?? []).map((itemId) => {
      const item = pool.get(itemId);
      if (item) return { itemId, title: item.title, archived: Boolean(item.archivedAt), missing: false };
      return pool.unread.length > 0
        ? { itemId, title: null, archived: false, missing: false, unread: true as const }
        : { itemId, title: null, archived: false, missing: true };
    }),
  );
}

/**
 * One plain-text line: `describeOutfit` over the titles (stale ones tagged),
 * its Markdown list flattened — the History tab and the tool both show it as
 * prose.
 */
export function summarizeHistorySlots(resolved: HistorySlots): string {
  const values = bySlot((slot) =>
    resolved[slot].map((entry) => {
      if (entry.missing) return `${entry.itemId} (no longer exists)`;
      if (entry.unread) return `${entry.itemId} (could not be read just now)`;
      return entry.archived ? `${entry.title} (archived)` : (entry.title ?? entry.itemId);
    }),
  );
  return describeOutfit(values)
    .split('\n')
    .map((line) => line.replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '').trim())
    .filter(Boolean)
    .join('; ');
}

/**
 * Who made an entry, for a reader. `selfLabel` is how the character the
 * timeline belongs to is named when they made it ("you" for the tool).
 *
 * An operator entry names the character the user was speaking as ("the
 * operator, as Bertie"); a Pascal entry names the custom tool ("Pascal's
 * dress_for_dinner"), and the roller when it was someone else. Entries from
 * before either was recorded fall back to "the operator" / "Pascal".
 */
export function changedByLabel(
  entry: {
    source: WardrobeHistorySource;
    actorCharacterId: string | null;
    actorToolName?: string | null;
    characterId: string;
  },
  actorName: string | null,
  selfLabel: string,
): string {
  switch (entry.source) {
    case 'operator': {
      if (!entry.actorCharacterId) return 'the operator';
      const as = actorName ?? (entry.actorCharacterId === entry.characterId ? selfLabel : null);
      return as ? `the operator, as ${as}` : 'the operator';
    }
    case 'pascal': {
      const pascal = entry.actorToolName ? `Pascal's ${entry.actorToolName}` : 'Pascal';
      return entry.actorCharacterId && entry.actorCharacterId !== entry.characterId && actorName
        ? `${pascal} (rolled by ${actorName})`
        : pascal;
    }
    case 'character':
      if (!entry.actorCharacterId || entry.actorCharacterId === entry.characterId) return selfLabel;
      return actorName ?? 'another character';
    case 'chat-start':
      return 'chat opened';
    case 'participant-added':
      return 'joined the chat';
    case 'merge':
      return 'merged';
    case 'seeded':
      return 'before history was kept';
  }
}
