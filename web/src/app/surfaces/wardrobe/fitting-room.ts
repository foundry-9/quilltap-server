/**
 * The Outfit Builder's fitting room: a transient composition used as the
 * avatar's source, a Save-as-outfit seed and, in a chat, a Try on.
 *
 * It is not the chat's stored outfit: nothing here reaches the equip route
 * until Try on. It is seeded once per character from what they wear (in a
 * chat) or from their defaults (out of one); what is composed before that is
 * replayed onto the seed, and Try on waits for it: a composition built on
 * nothing would undress them. Outfits put on since ride beside
 * the slots as `wornBundleIds`, so the wear ledger can credit them; every
 * wholesale replacement resets them with it.
 */

import { computed, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { fetchJson } from '@/lib/fetch-helpers';
import { queryKeys } from '@/lib/query/keys';
import {
  allEquippedItemIds,
  cloneEquippedSlots,
  equippedSlotsEqual,
  makeEmptyEquippedSlots,
  type EquippedSlots,
  type WardrobeItem,
} from '@/lib/schemas/wardrobe.types';
import type { ConfirmFn } from '@/lib/ui/confirm';
import { buildDefaultOutfitWithCredit } from '@/lib/wardrobe/default-outfit';
import {
  appendWornBundleIds,
  buildSetAllEquipBody,
  rebaseStagedGestures,
  type StagedGesture,
} from '@/lib/wardrobe/staged-live-outfits';

import { ToastService } from '../../ui/toast.service';

export interface FittingRoomOptions {
  chatId: () => string | null;
  characterId: () => string | null;
  /** In a chat: the character's worn slots, or undefined until they arrive. */
  wornSlots: () => EquippedSlots | undefined;
  /** The character's wearable pool (defaults are picked from it). */
  items: () => readonly WardrobeItem[];
  /** Everything they can reach, archived included: only to tell which of a default outfit's pieces are archived. */
  reachable: () => readonly WardrobeItem[];
  /** True once that read has settled, successfully or not. The defaults are not seeded before. */
  reachableReady: () => boolean;
  requestConfirmation: ConfirmFn;
}

export interface FittingRoom {
  readonly slots: Signal<EquippedSlots>;
  /** True once the composition is seeded. In a chat, Try on is refused before. */
  readonly ready: Signal<boolean>;
  apply: (gesture: StagedGesture) => void;
  resetToWorn: () => Promise<void>;
  resetToDefaults: () => Promise<void>;
  clearAll: () => Promise<void>;
  /** Every distinct id in the composition, slot order: the Save-as-outfit components. */
  componentIds: () => string[];
  /** Try on: `set_all` the composition. Resolves true on success. */
  wear: () => Promise<boolean>;
}

/** Call it in an injection context. */
export function fittingRoom({
  chatId,
  characterId,
  wornSlots,
  items,
  reachable,
  reachableReady,
  requestConfirmation,
}: FittingRoomOptions): FittingRoom {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const slots = signal<EquippedSlots>(makeEmptyEquippedSlots());
  const wornBundleIds = signal<string[]>([]);
  const seededFor = signal<string | null>(null);
  const seedKey = () => `${characterId()}|${chatId() ?? 'no-chat'}`;
  const ready = computed(() => seededFor() === seedKey());
  // What was composed before the seed, and for whom.
  let early: { key: string; gestures: StagedGesture[] } = { key: '', gestures: [] };
  const recordEarly = (gestures: (previous: StagedGesture[]) => StagedGesture[]): void => {
    if (ready()) return;
    const key = seedKey();
    early = { key, gestures: gestures(early.key === key ? early.gestures : []) };
  };

  // Seed once per character. In a chat wait for the worn snapshot; out of one
  // wait for the items and the archived ones beside them, so the defaults can
  // be picked out.
  effect(() => {
    const character = characterId();
    const chat = chatId();
    const worn = chat !== null ? wornSlots() : undefined;
    const pool = items();
    const lookup = reachable();
    const lookupReady = reachableReady();
    if (!character) return;
    if (chat !== null && !worn) return;
    if (!worn && (pool.length === 0 || !lookupReady)) return;

    const key = seedKey();
    if (untracked(seededFor) === key) return;
    const seed = worn
      ? { slots: cloneEquippedSlots(worn), wornBundles: [] as WardrobeItem[] }
      : buildDefaultOutfitWithCredit([...pool], lookup);
    untracked(() => {
      const composed = rebaseStagedGestures(seed.slots, early.key === key ? early.gestures : []);
      early = { key: '', gestures: [] };
      slots.set(composed.slots);
      wornBundleIds.set(appendWornBundleIds(seed.wornBundles.map((bundle) => bundle.id), composed.wornBundleIds));
      seededFor.set(key);
    });
  });

  /** Replace the composition wholesale, asking first if it would discard work. */
  const replaceWith = async (target: EquippedSlots, bundleIds: string[], question: string): Promise<void> => {
    if (
      !equippedSlotsEqual(slots(), target) &&
      !(await requestConfirmation({ body: question, confirmLabel: 'Replace outfit', tone: 'danger' }))
    ) {
      return;
    }
    recordEarly(() => [{ mutate: () => cloneEquippedSlots(target), wornBundleIds: bundleIds }]);
    slots.set(target);
    wornBundleIds.set(bundleIds);
  };

  return {
    slots: slots.asReadonly(),
    ready,
    apply: (gesture) => {
      recordEarly((previous) => [...previous, gesture]);
      slots.update((previous) => gesture.mutate(previous));
      if (gesture.wornBundleIds.length > 0) {
        wornBundleIds.update((previous) => appendWornBundleIds(previous, gesture.wornBundleIds));
      }
    },
    resetToWorn: async () => {
      if (!characterId()) return;
      const worn = wornSlots();
      await replaceWith(
        worn ? cloneEquippedSlots(worn) : makeEmptyEquippedSlots(),
        [],
        'Discard your composition and start from what’s currently worn?',
      );
    },
    resetToDefaults: async () => {
      const { slots: target, wornBundles } = buildDefaultOutfitWithCredit([...items()], reachable());
      await replaceWith(
        target,
        wornBundles.map((bundle) => bundle.id),
        'Discard your composition and start from this character’s default outfit?',
      );
    },
    clearAll: () => replaceWith(makeEmptyEquippedSlots(), [], 'Empty every slot in the Outfit Builder?'),
    componentIds: () => allEquippedItemIds(slots()),
    wear: async () => {
      const character = characterId();
      const chat = chatId();
      if (!character || !chat || !ready()) return false;
      const result = await fetchJson<{ equippedSlots: EquippedSlots }>(`/api/v1/chats/${chat}?action=equip`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSetAllEquipBody(character, slots(), wornBundleIds())),
      });
      if (!result.ok) {
        toasts.error(result.error || 'Failed to wear this outfit');
        return false;
      }
      toasts.success('Worn!');
      await queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.all });
      return true;
    },
  };
}
