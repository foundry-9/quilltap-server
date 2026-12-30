/**
 * Row actions for a wardrobe list (star, archive, draw a picture, delete,
 * duplicate, pronoun guidance), and the overlays they open.
 *
 * In a character's merged view every item is addressed through the wardrobe
 * its origin names, so a borrowed one is never written through General;
 * elsewhere through the browsed container. Every write goes through one
 * mutation whose success refreshes every list showing the item.
 *
 * A guidance change on a leaf, or on an outfit none of whose pieces would
 * change, is written at once; otherwise `guidancePrompt` is set and the
 * "And the pieces?" dialog asks. The server works out the pieces.
 */

import { computed, inject, signal } from '@angular/core';
import { injectMutation, QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { fetchJson } from '@/lib/fetch-helpers';
import { queryKeys } from '@/lib/query/keys';
import {
  isComposite,
  type PronounGuidanceChange,
  type PronounGuidanceComponentMode,
  type WardrobeItem,
} from '@/lib/schemas/wardrobe.types';
import type { ConfirmFn } from '@/lib/ui/confirm';
import { pronounGuidanceToast } from '@/lib/ui/wardrobe/pronoun-guidance-wording';
import { generateWardrobeItemImage } from '@/lib/wardrobe/item-images-client';
import { applyPronounGuidanceChange, pronounGuidancePieces } from '@/lib/wardrobe/pronoun-guidance';
import {
  containerForListedItem,
  encodeWardrobeContainer,
  wardrobeCollectionActionUrl,
  wardrobeItemUrl,
  type ListedWardrobeItem,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container';

import { ToastService } from '../../ui/toast.service';
import { itemOverlays } from '../item-browser/item-overlays';

export type WardrobeEditorRequest =
  | { kind: 'edit'; item: ListedWardrobeItem }
  | {
      kind: 'create';
      mode: 'single' | 'bundle';
      componentItemIds: string[];
      /** The folder being browsed: where the editor files the new item by default. */
      folder?: string;
    };

export interface WardrobeItemActionsOptions {
  /** The wardrobe being browsed (null while nothing is selected). */
  container: () => WardrobeContainer | null;
  /** Chat context, so a write can refresh what its characters wear. */
  chatId: () => string | null;
  requestConfirmation: ConfirmFn;
}

/** What the list knows when the row menu asks for a guidance change. */
export interface PronounGuidanceRequestContext {
  /** Every item the row can resolve components against (other wardrobes' included). */
  pool: readonly ListedWardrobeItem[];
  /** The Pronoun-aware list's predicate, when it is in force (a character's view). */
  shows?: (item: { pronounGuidance?: readonly string[] | null }) => boolean;
}

/** An outfit's guidance change waiting on "and the pieces?". */
export interface PronounGuidancePrompt {
  item: ListedWardrobeItem;
  change: PronounGuidanceChange;
  /** Same-wardrobe pieces whose guidance would actually change. */
  changing: number;
  /** Components living in another wardrobe (left alone). */
  elsewhere: number;
  /** The Pronoun-aware list would drop the outfit after the change. */
  hidesItem: boolean;
  /** …or at least one of the pieces that would change. */
  hidesPieces: boolean;
}

interface ItemResponse {
  wardrobeItem?: WardrobeItem;
  componentsChanged?: number;
}

interface ItemRequest {
  url: string;
  method: 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
}

/** Call it in an injection context. */
export function wardrobeItemActions({ container, chatId, requestConfirmation }: WardrobeItemActionsOptions) {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);

  // The "and the pieces?" question counts as an overlay, so the hosting dialog
  // does not take a click inside it for a click outside (bug 229).
  const guidancePrompt = signal<PronounGuidancePrompt | null>(null);
  const overlays = itemOverlays<ListedWardrobeItem, WardrobeEditorRequest>(computed(() => guidancePrompt() !== null));
  const updatingDefaultId = signal<string | null>(null);
  // Every item whose picture is being drawn. A set, not one id: two rows may
  // each have a commission out.
  const generatingImageIds = signal<ReadonlySet<string>>(new Set());

  /** Re-read every wardrobe list and folder tree and, in a chat, the worn snapshot. */
  const refresh = async (): Promise<void> => {
    const chat = chatId();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.lists }),
      queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.folderLists }),
      ...(chat ? [queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.outfit(chat) })] : []),
    ]);
  };

  const mutation = injectMutation(() => ({
    mutationFn: async ({ url, method, body }: ItemRequest) => {
      const result = await fetchJson<ItemResponse>(url, {
        method,
        ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      if (!result.ok) throw new Error(result.error || 'The wardrobe would not oblige');
      return result.data;
    },
    onSuccess: () => refresh(),
  }));

  /** Run one item request for its answer; toast and resolve null on failure. */
  const send = async (request: ItemRequest, failure: string): Promise<ItemResponse | null> => {
    try {
      return (await mutation.mutateAsync(request)) ?? {};
    } catch (error) {
      toasts.error(error instanceof Error && error.message ? error.message : failure);
      return null;
    }
  };

  /** The container an item's routes live under, from this view. */
  const addressOf = (item: ListedWardrobeItem): WardrobeContainer | null => {
    const at = container();
    return at?.scope === 'character' ? containerForListedItem(item) : at;
  };

  const update = (item: WardrobeItem, body: Record<string, unknown>): Promise<ItemResponse | null> => {
    const home = addressOf(item);
    return home
      ? send({ url: wardrobeItemUrl(home, item.id), method: 'PUT', body }, 'Failed to update item')
      : Promise.resolve(null);
  };

  const toggleDefault = async (item: WardrobeItem): Promise<void> => {
    if (!addressOf(item)) return;
    updatingDefaultId.set(item.id);
    try {
      await update(item, { isDefault: !item.isDefault });
    } finally {
      updatingDefaultId.set(null);
    }
  };

  /** Star or unstar one item (an outfit too): starred items lead every list. */
  const toggleStarred = async (item: WardrobeItem): Promise<void> => {
    await update(item, { starred: !item.starred });
  };

  /**
   * Archive or restore one garment. Archiving hides it from the pickers; it
   * does NOT strip it off anyone wearing it, and nobody may put it back on
   * until it is restored.
   */
  const toggleArchived = async (item: WardrobeItem): Promise<void> => {
    await update(item, { archived: !item.archivedAt });
  };

  const remove = async (item: WardrobeItem): Promise<void> => {
    const home = addressOf(item);
    if (!home) return;
    const confirmed = await requestConfirmation({
      body: `Delete "${item.title}"? This cannot be undone.`,
      confirmLabel: 'Delete item',
      tone: 'danger',
    });
    if (!confirmed) return;
    if (await send({ url: wardrobeItemUrl(home, item.id), method: 'DELETE' }, 'Failed to delete item')) {
      toasts.success(`Deleted "${item.title}"`);
    }
  };

  /** The copy stays where the original lives; the server picks its "(copy)" title. */
  const duplicate = async (item: WardrobeItem): Promise<void> => {
    const home = addressOf(item);
    if (!home) return;
    const url = wardrobeCollectionActionUrl(home, 'duplicate');
    if (await send({ url, method: 'POST', body: { itemId: item.id } }, 'Failed to duplicate item')) {
      toasts.success(`Duplicated "${item.title}"`);
    }
  };

  /** `hidden` says the Pronoun-aware list will now drop something, so the toast can say why. */
  const changePronounGuidance = async (
    item: ListedWardrobeItem,
    change: PronounGuidanceChange,
    components: PronounGuidanceComponentMode,
    hidden: boolean,
  ): Promise<void> => {
    const home = addressOf(item);
    if (!home) return;
    const result = await send(
      {
        url: wardrobeCollectionActionUrl(home, 'pronoun-guidance'),
        method: 'POST',
        body: { itemIds: [item.id], change, components },
      },
      'The guidance would not take',
    );
    if (result) toasts.success(pronounGuidanceToast(item.title, change, result.componentsChanged ?? 0, hidden));
  };

  const requestPronounGuidance = (
    item: ListedWardrobeItem,
    change: PronounGuidanceChange,
    { pool, shows }: PronounGuidanceRequestContext,
  ): void => {
    const hides = (candidate: { pronounGuidance?: readonly string[] | null }): boolean =>
      !!shows &&
      shows(candidate) &&
      !shows({ pronounGuidance: applyPronounGuidanceChange(candidate.pronounGuidance, change) });
    const hidesItem = hides(item);
    if (!isComposite(item)) {
      void changePronounGuidance(item, change, 'none', hidesItem);
      return;
    }
    // An item's wardrobe is the one its origin names; without one, the one
    // this view addresses it through.
    const wardrobeOf = (candidate: ListedWardrobeItem): string | null => {
      const home = candidate.origin ? containerForListedItem(candidate) : addressOf(candidate);
      return home ? encodeWardrobeContainer(home) : null;
    };
    const own = wardrobeOf(item);
    const sameWardrobe = pool.filter((candidate) => wardrobeOf(candidate) === own);
    const { pieces, changing } = pronounGuidancePieces([item], sameWardrobe, change);
    if (changing.length === 0) {
      void changePronounGuidance(item, change, 'none', hidesItem);
      return;
    }
    const sameIds = new Set(sameWardrobe.map((candidate) => candidate.id));
    const referenced = new Set([item, ...pieces].flatMap((piece) => piece.componentItemIds));
    guidancePrompt.set({
      item,
      change,
      changing: changing.length,
      elsewhere: pool.filter((candidate) => referenced.has(candidate.id) && !sameIds.has(candidate.id)).length,
      hidesItem,
      hidesPieces: changing.some(hides),
    });
  };

  /** Answer the question: the pieces too, the outfit alone, or (null) nothing. */
  const answerGuidancePrompt = (components: PronounGuidanceComponentMode | null): void => {
    const prompt = guidancePrompt();
    guidancePrompt.set(null);
    if (!prompt || components === null) return;
    const hidden = prompt.hidesItem || (components === 'apply' && prompt.hidesPieces);
    void changePronounGuidance(prompt.item, prompt.change, components, hidden);
  };

  /** Draw a picture with the designated wardrobe profile (the editor has the picker). */
  const generateImage = async (item: WardrobeItem): Promise<void> => {
    const home = addressOf(item);
    if (!home || generatingImageIds().has(item.id)) return;
    generatingImageIds.update((ids) => new Set(ids).add(item.id));
    try {
      const result = await generateWardrobeItemImage(item.id, home);
      toasts.success(
        result.rerouted
          ? `A portrait of "${item.title}" is hung — drawn at the uncensored desk`
          : `A portrait of "${item.title}" is hung`,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.images(item.id) });
      await refresh();
    } catch (error) {
      toasts.error(getErrorMessage(error, 'Failed to generate a picture'));
    } finally {
      generatingImageIds.update((ids) => new Set([...ids].filter((id) => id !== item.id)));
    }
  };

  /** Open a row's current picture full screen, addressed through the wardrobe it hangs in. */
  const openImage = (item: ListedWardrobeItem): void => {
    const home = addressOf(item);
    if (home && item.imageFileId) overlays.openImageView({ item, container: home });
  };

  return {
    ...overlays,
    updatingDefaultId: updatingDefaultId.asReadonly(),
    generatingImageIds: generatingImageIds.asReadonly(),
    guidancePrompt: guidancePrompt.asReadonly(),
    requestPronounGuidance,
    answerGuidancePrompt,
    toggleDefault,
    toggleStarred,
    toggleArchived,
    remove,
    duplicate,
    generateImage,
    openImage,
    openEditor: (item: ListedWardrobeItem) => overlays.openEditorWith({ kind: 'edit', item }),
    openCreate: (mode: 'single' | 'bundle', componentItemIds: string[] = [], options?: { folder?: string }) =>
      overlays.openEditorWith({ kind: 'create', mode, componentItemIds, folder: options?.folder }),
    addressOf,
    refresh,
    /** Ask the operator to confirm (the folder delete uses it too). */
    confirm: requestConfirmation,
  };
}

export type WardrobeItemActions = ReturnType<typeof wardrobeItemActions>;
