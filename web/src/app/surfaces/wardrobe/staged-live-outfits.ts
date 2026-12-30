/**
 * Staged Live-outfit edits.
 *
 * Every Live-tab gesture stages here, keyed by character, and on Done each
 * character whose staged slots differ from their baseline gets one `set_all`:
 * at most one announcement and one new avatar per character per visit.
 *
 * The pure core (rebasing, classification, the `set_all` body) is
 * `lib/wardrobe/staged-live-outfits.ts`; this holds the state and the two
 * moments that need it: seeding from the worn snapshot (replaying any gesture
 * made before it arrived, bug 61) and the Done flush, which waits for a
 * snapshot still on its way before it says that none came.
 *
 * The History tab's "Wear again" stages here too. On Done a staged rollback
 * that still matches what the Live tab shows is committed through
 * `?action=wardrobe-rollback`, so the history's cursor moves rather than a new
 * entry being appended; one edited further is an ordinary `set_all`.
 */

import { Injector, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { fetchJson } from '@/lib/fetch-helpers';
import { queryKeys } from '@/lib/query/keys';
import {
  EMPTY_EQUIPPED_SLOTS,
  cloneEquippedSlots,
  equippedSlotsEqual,
  makeEmptyEquippedSlots,
  type EquippedSlots,
} from '@/lib/schemas/wardrobe.types';
import type { ConfirmFn } from '@/lib/ui/confirm';
import {
  appendWornBundleIds,
  buildSetAllEquipBody,
  classifyStagedOutfits,
  rebaseStagedGestures,
  rollbackGesture,
  rollbackTargetSlots,
  standingRollbacks,
  type HistoryEntrySlots,
  type StagedGesture,
  type StagedRollback,
} from '@/lib/wardrobe/staged-live-outfits';

import { ToastService } from '../../ui/toast.service';

interface RollbackResponse {
  restoredIndex: number;
  skipped?: { itemId: string; title: string | null; reason: 'archived' | 'missing' }[];
}

/** How long Done waits for a worn snapshot that is still being read, before it asks. */
export const WORN_WAIT_MS = 5_000;

export interface StagedLiveOutfitsOptions {
  chatId: () => string | null;
  /** The character the Live tab is showing. */
  characterId: () => string | null;
  /** A character's worn slots, or undefined until the snapshot arrives. */
  wornSlots: (characterId: string | null) => EquippedSlots | undefined;
  /** True while that snapshot is being read. */
  wornLoading: () => boolean;
  /** Display name for a character id (the unresolved-snapshot question names them). */
  characterName: (characterId: string) => string | undefined;
  requestConfirmation: ConfirmFn;
}

export interface StagedLiveOutfits {
  /** What the Live tab shows: the staged slots, else the worn snapshot, else empty. */
  readonly displaySlots: Signal<EquippedSlots>;
  /** Stage one gesture for the current character. No server call. */
  apply: (gesture: StagedGesture) => void;
  /** Commit every changed character. Resolves true when the dialog may close. */
  flush: () => Promise<boolean>;
  /** True when a character has staged edits Done would commit. */
  isDirty: (characterId: string) => boolean;
  /** Stage a return to a recorded outfit, replacing any other staging. Nothing is sent until Done. */
  stageRollback: (entry: { index: number; slots: HistoryEntrySlots }) => void;
  /** The history index the staging returns a character to, or null when none is staged or it was edited since. */
  stagedRollbackIndex: (characterId: string) => number | null;
  /** Throw away a character's staged edits; the Live tab re-seeds from the worn snapshot. */
  discard: (characterId: string) => void;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

/** Call it in an injection context. */
export function stagedLiveOutfits(options: StagedLiveOutfitsOptions): StagedLiveOutfits {
  const { chatId, characterId, wornSlots, wornLoading, characterName, requestConfirmation } = options;
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const injector = inject(Injector);

  const staged = signal<Record<string, EquippedSlots>>({});
  // Outfits the staged gestures put on, per character. The staged slots hold
  // only the dissolved garments, so these ids ride beside them on the
  // `set_all` for the wear ledger. Recomputed on rebase, cleared on commit.
  const wornBundles = signal<Record<string, string[]>>({});
  // History-tab picks, per character, until Done or discard.
  const rollbacks = signal<Record<string, StagedRollback>>({});
  /** What each character wore when seeded; a commit moves it. */
  const baseline = signal<Record<string, EquippedSlots>>({});
  const seeded = new Set<string>();
  // Gestures made before the worn snapshot arrived. The seeding replays them
  // onto the real slots; without this a fast click is either overwritten by
  // the seed or committed against an empty base, undressing everything never
  // touched.
  const pending: Record<string, StagedGesture[]> = {};
  // Bumped by `discard`, so the seeding runs again even if the snapshot has
  // not changed since.
  const reseed = signal(0);

  const seedKey = (id: string) => `${id}|${chatId() ?? 'no-chat'}`;

  // Seed a character once there is a worn snapshot for them; a refetch must
  // not blow away edits in progress.
  const seedFromWorn = (id: string): void => {
    const worn = wornSlots(id);
    if (chatId() === null || !worn) return;
    const key = seedKey(id);
    if (seeded.has(key)) return;
    seeded.add(key);
    const seed = rebaseStagedGestures(worn, pending[id] ?? []);
    delete pending[id];
    untracked(() => {
      baseline.update((previous) => ({ ...previous, [id]: cloneEquippedSlots(worn) }));
      // The staged slots and their outfit claims rebase together.
      staged.update((previous) => ({ ...previous, [id]: seed.slots }));
      wornBundles.update((previous) => ({ ...previous, [id]: seed.wornBundleIds }));
    });
  };

  // The character shown, and any staged before the snapshot and since left.
  effect(() => {
    reseed();
    const id = characterId();
    if (id) seedFromWorn(id);
    for (const waiting of Object.keys(pending)) seedFromWorn(waiting);
  });

  /**
   * Seed the characters staged before their snapshot, waiting for a read that
   * is still on its way: "not yet" is not "never came". Ends when all are
   * seeded, when the read ends without them, or after `WORN_WAIT_MS`.
   */
  const seedPending = async (): Promise<void> => {
    const unread = () => Object.keys(pending).some((id) => !wornSlots(id));
    if (untracked(() => unread() && wornLoading())) {
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer);
          watcher.destroy();
          resolve();
        };
        const timer = setTimeout(finish, WORN_WAIT_MS);
        const watcher = effect(
          () => {
            if (!wornLoading() || !unread()) finish();
          },
          { injector },
        );
      });
    }
    untracked(() => Object.keys(pending).forEach(seedFromWorn));
  };

  const apply = (gesture: StagedGesture): void => {
    const id = characterId();
    if (chatId() === null || !id) return;
    // Until the snapshot has seeded there is no honest base to stage onto:
    // the gesture shows against an empty one, and is recorded so the seed can
    // replay it onto the real slots.
    if (!seeded.has(seedKey(id))) pending[id] = [...(pending[id] ?? []), gesture];
    if (gesture.wornBundleIds.length > 0) {
      wornBundles.update((previous) => ({ ...previous, [id]: appendWornBundleIds(previous[id], gesture.wornBundleIds) }));
    }
    const worn = wornSlots(id);
    staged.update((previous) => ({
      ...previous,
      [id]: gesture.mutate(previous[id] ?? (worn ? cloneEquippedSlots(worn) : makeEmptyEquippedSlots())),
    }));
  };

  const post = <T>(action: 'equip' | 'wardrobe-rollback', body: unknown) => {
    const init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    return action === 'equip'
      ? fetchJson<T>(`/api/v1/chats/${chatId()}?action=equip`, init)
      : fetchJson<T>(`/api/v1/chats/${chatId()}?action=wardrobe-rollback`, init);
  };

  // A character staged against no baseline at all is *not* clean: their
  // snapshot never arrived, so the staging was built on an empty base and
  // committing it would undress them. That is put to the operator rather than
  // passed off as a save.
  const flush = async (): Promise<boolean> => {
    if (!chatId()) return true;
    await seedPending();
    const { dirty, unresolved } = classifyStagedOutfits(staged(), baseline(), wornBundles());

    if (unresolved.length > 0) {
      const names = unresolved.map((id) => characterName(id) ?? 'this character').join(', ');
      const discard = await requestConfirmation({
        body: `Word of what ${names} is presently wearing never reached us, so your alterations cannot be saved. Close the wardrobe and let them go?`,
        confirmLabel: 'Discard changes',
        tone: 'danger',
      });
      if (!discard) return false;
    }

    const standing = standingRollbacks(rollbacks(), staged(), baseline(), wornBundles());
    const rolledBack = new Set(standing.map((rollback) => rollback.characterId));
    const setAll = dirty.filter((outfit) => !rolledBack.has(outfit.characterId));
    if (setAll.length === 0 && standing.length === 0) return true;

    let allOk = true;
    for (const { characterId: id, index, slots } of standing) {
      const result = await post<RollbackResponse>('wardrobe-rollback', { characterId: id, index });
      if (!result.ok || !result.data) {
        toasts.error(result.error || 'Could not return to that outfit');
        allOk = false;
        continue;
      }
      baseline.update((previous) => ({ ...previous, [id]: cloneEquippedSlots(slots) }));
      rollbacks.update((previous) => without(previous, id));
      const skipped = result.data.skipped ?? [];
      if (skipped.length > 0) {
        const names = skipped.map((item) => item.title ?? item.itemId).join(', ');
        toasts.success(
          `Back in outfit ${result.data.restoredIndex}. ${skipped.length} item${skipped.length === 1 ? '' : 's'} could not be put back on: ${names}`,
        );
      }
    }

    for (const { characterId: id, slots, wornBundleIds } of setAll) {
      const result = await post<{ equippedSlots: EquippedSlots }>('equip', buildSetAllEquipBody(id, slots, wornBundleIds));
      if (!result.ok) {
        toasts.error(result.error || 'Failed to update outfit');
        allOk = false;
        continue;
      }
      baseline.update((previous) => ({ ...previous, [id]: cloneEquippedSlots(slots) }));
      // Committed: the claims went with the slots, so the next round starts clean.
      wornBundles.update((previous) => without(previous, id));
      rollbacks.update((previous) => without(previous, id));
    }
    // A committed outfit may have put garments on: every wear tally, and the
    // worn snapshot itself, is stale.
    await queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.all });
    return allOk;
  };

  return {
    displaySlots: computed(() => {
      const id = characterId();
      return id ? (staged()[id] ?? wornSlots(id) ?? EMPTY_EQUIPPED_SLOTS) : EMPTY_EQUIPPED_SLOTS;
    }),
    apply,
    flush,
    isDirty: (id) => {
      const slots = staged()[id];
      if (!slots) return (pending[id]?.length ?? 0) > 0;
      const base = baseline()[id];
      if (!base) return true;
      return (
        !equippedSlotsEqual(slots, base) || (wornBundles()[id]?.length ?? 0) > 0 || rollbacks()[id] !== undefined
      );
    },
    stageRollback: (entry) => {
      const id = characterId();
      if (chatId() === null || !id) return;
      const gesture = rollbackGesture(entry.slots);
      // The pick replaces the outfit outright, so it is applied to the worn
      // snapshot: any earlier staging, and its outfit claims, goes.
      delete pending[id];
      if (!seeded.has(seedKey(id))) pending[id] = [gesture];
      wornBundles.update((previous) => without(previous, id));
      const base = baseline()[id] ?? wornSlots(id);
      staged.update((previous) => ({
        ...previous,
        [id]: gesture.mutate(base ? cloneEquippedSlots(base) : makeEmptyEquippedSlots()),
      }));
      rollbacks.update((previous) => ({ ...previous, [id]: { index: entry.index, slots: entry.slots } }));
    },
    stagedRollbackIndex: (id) => {
      const rollback = rollbacks()[id];
      const slots = staged()[id];
      if (!rollback || !slots) return null;
      const base = baseline()[id] ?? wornSlots(id);
      if (!base) return rollback.index;
      return equippedSlotsEqual(slots, rollbackTargetSlots(rollback.slots, base)) ? rollback.index : null;
    },
    discard: (id) => {
      seeded.delete(seedKey(id));
      delete pending[id];
      baseline.update((previous) => without(previous, id));
      staged.update((previous) => without(previous, id));
      wornBundles.update((previous) => without(previous, id));
      rollbacks.update((previous) => without(previous, id));
      reseed.update((count) => count + 1);
    },
  };
}
