/**
 * The Wardrobe's client data: one tier's garments, a character's merged pool,
 * what a chat's cast is wearing, a wardrobe's folders and its dressing
 * instructions, and the pronoun-aware filter. The port of the
 * `lib/hooks/use-*wardrobe*` hooks, `use-outfit.ts`,
 * `use-pronoun-guidance-filter.ts` and `hooks/useWardrobeListData.ts`.
 *
 * No polling: every write through a wardrobe location publishes the
 * `wardrobe` realtime topic, which refreshes the lists. Nothing is merged
 * here either: a character's pool is the server's.
 *
 * Every `inject…` function is called in an injection context, and follows the
 * signals its arguments read.
 */

import { computed, effect, inject, signal, type Signal } from '@angular/core';
import { injectQuery, QueryClient } from '@tanstack/angular-query';

import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import { standardPronounSubjectOf } from '@/lib/characters/pronoun-presets';
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  EMPTY_EQUIPPED_SLOTS,
  type EquippedOutfitState,
  type EquippedSlots,
  type WardrobeItem,
} from '@/lib/schemas/wardrobe.types';
import type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';
import { fitsPronounGuidance } from '@/lib/wardrobe/pronoun-guidance';
import {
  GENERAL_CONTAINER,
  characterWardrobePoolUrl,
  encodeWardrobeContainer,
  mergeWardrobeTiers,
  wardrobeCollectionActionUrl,
  wardrobeCollectionUrl,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container';

import { readReactive, type Reactive } from '../../data/reactive';
import {
  injectItemFolderMutations,
  injectItemFolders,
  type ItemFolders,
  type WardrobeFolderComponentMode,
} from '../item-browser/item-folders';

export type { TierItem } from '@/lib/ui/wardrobe/tier-item.types';

const NO_ITEMS: TierItem[] = [];

// ---- one tier ---------------------------------------------------------------

export interface WardrobeTier {
  /** The tier's items, or undefined until the read lands (or when it failed or is not wanted). */
  readonly items: Signal<TierItem[] | undefined>;
  readonly loading: Signal<boolean>;
  /** True once a read has settled, successfully or not. */
  readonly fetched: Signal<boolean>;
}

/** One wardrobe's own collection, exactly as its `Wardrobe/` folder holds it. A null container skips the read. */
export function injectWardrobeTier(
  container: Reactive<WardrobeContainer | null>,
  options?: Reactive<{ includeArchived?: boolean } | undefined>,
): WardrobeTier {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const includeArchived = readReactive(options)?.includeArchived === true;
    return {
      queryKey: queryKeys.wardrobe.list(at ? encodeWardrobeContainer(at) : 'none', { includeArchived }),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const url = wardrobeCollectionUrl(at as WardrobeContainer, { includeArchived });
        const data = await apiFetch<{ wardrobeItems?: TierItem[] }>(url, { signal });
        return data?.wardrobeItems ?? [];
      },
      enabled: at !== null,
    };
  });

  effect(() => {
    const error = query.error();
    if (!error) return;
    const at = readReactive(container);
    console.warn('[injectWardrobeTier] Failed to load wardrobe tier', {
      containerKey: at ? encodeWardrobeContainer(at) : 'none',
      error,
    });
  });

  const wanted = computed(() => readReactive(container) !== null);
  return {
    items: computed(() => (wanted() ? query.data() : undefined)),
    loading: computed(() => wanted() && query.isLoading()),
    fetched: computed(() => wanted() && query.isFetched()),
  };
}

// ---- a character's pool -------------------------------------------------------

export interface CharacterWardrobeOptions {
  /** Project whose stores should be folded in (the project tier). */
  projectId?: string | null;
  /** Chat whose project the server folds in when `projectId` isn't known directly. */
  chatId?: string | null;
  /** Fold archived garments into the result, flagged rather than hidden. */
  includeArchived?: boolean;
}

export interface CharacterWardrobe {
  /** The merged pool, each item with the `origin` of the tier it was found in and its `wear` tally. */
  readonly items: Signal<TierItem[]>;
  readonly loading: Signal<boolean>;
  /** True once the read has settled, even when it came to nothing. */
  readonly fetched: Signal<boolean>;
  /** The project tier the server folded in, or null when there is none. */
  readonly projectId: Signal<string | null>;
}

/**
 * A character's wearable garments across every tier, as one read of the
 * server's merge (`?shared=true`): character > group > project > General. A
 * null character skips the read.
 */
export function injectCharacterWardrobe(
  characterId: Reactive<string | null | undefined>,
  options?: Reactive<CharacterWardrobeOptions | undefined>,
): CharacterWardrobe {
  const wanted = computed(() => {
    const opts = readReactive(options);
    const projectId = opts?.projectId ?? null;
    return {
      characterId: readReactive(characterId) || null,
      projectId,
      // An explicit project wins; the chat is only sent when there is none.
      chatId: projectId ? null : (opts?.chatId ?? null),
      includeArchived: opts?.includeArchived === true,
    };
  });
  const query = injectQuery(() => {
    const { characterId: id, ...filters } = wanted();
    return {
      queryKey: queryKeys.wardrobe.pool(id ?? 'none', filters),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const url = characterWardrobePoolUrl(id as string, filters);
        const data = await apiFetch<{ projectId?: string | null; wardrobeItems?: TierItem[] }>(url, { signal });
        return { projectId: data?.projectId ?? null, items: data?.wardrobeItems ?? NO_ITEMS };
      },
      enabled: id !== null,
    };
  });

  effect(() => {
    const error = query.error();
    if (error) {
      console.warn('[injectCharacterWardrobe] Failed to load the character wardrobe', {
        characterId: wanted().characterId,
        error,
      });
    }
  });

  const enabled = computed(() => wanted().characterId !== null);
  return {
    items: computed(() => (enabled() ? (query.data()?.items ?? NO_ITEMS) : NO_ITEMS)),
    loading: computed(() => enabled() && query.isLoading()),
    fetched: computed(() => enabled() && query.isFetched()),
    projectId: computed(() => (enabled() ? query.data()?.projectId : null) ?? wanted().projectId),
  };
}

// ---- a shared container ---------------------------------------------------------

export interface ContainerWardrobe {
  /** Items that live in the container itself: the editable set. */
  readonly items: Signal<TierItem[]>;
  /** `items` plus General's (each with its own origin), for resolving an outfit's components. */
  readonly resolutionItems: Signal<TierItem[]>;
  readonly loading: Signal<boolean>;
  readonly fetched: Signal<boolean>;
}

/**
 * One *shared* wardrobe (Quilltap General, a project's, a group's) with no
 * tier merging. General is read beside it, archived items included, so an
 * outfit's pieces resolve. Null, or a character's container, reads nothing.
 */
export function injectContainerWardrobe(
  container: Reactive<WardrobeContainer | null>,
  options?: Reactive<{ includeArchived?: boolean } | undefined>,
): ContainerWardrobe {
  const active = computed(() => {
    const at = readReactive(container);
    return at && at.scope !== 'character' ? at : null;
  });
  const isGeneral = computed(() => active()?.scope === 'general');
  const own = injectWardrobeTier(active, options);
  const general = injectWardrobeTier(() => (active() && !isGeneral() ? GENERAL_CONTAINER : null), {
    includeArchived: true,
  });
  return {
    items: computed(() => own.items() ?? NO_ITEMS),
    resolutionItems: computed(() =>
      active()
        ? mergeWardrobeTiers([own.items(), isGeneral() ? undefined : general.items()], { includeArchived: true })
        : NO_ITEMS,
    ),
    loading: own.loading,
    fetched: computed(() => own.fetched() && (isGeneral() || general.fetched())),
  };
}

// ---- what a vantage can reach -----------------------------------------------------

/**
 * The wardrobe a Workbench vantage looks at: a character's merged pool (no
 * project tier: the Workbench has no chat) or one shared wardrobe. Archived
 * items are always included, flagged, so a reference to a retired garment
 * still resolves and can say so. `null` (or the `none` vantage) reads nothing.
 */
export function injectWardrobeVantageItems(vantage: Reactive<WardrobeVantage | null>): ContainerWardrobe {
  const characterId = computed(() => {
    const from = readReactive(vantage);
    return from?.kind === 'character' ? from.characterId || null : null;
  });
  const container = computed(() => {
    const from = readReactive(vantage);
    return from?.kind === 'container' ? from.container : null;
  });
  const character = injectCharacterWardrobe(characterId, { includeArchived: true });
  const shared = injectContainerWardrobe(container, { includeArchived: true });
  const ofCharacter = computed(() => characterId() !== null);
  return {
    items: computed(() => (ofCharacter() ? character.items() : shared.items())),
    resolutionItems: computed(() => (ofCharacter() ? character.items() : shared.resolutionItems())),
    loading: computed(() => (ofCharacter() ? character.loading() : shared.loading())),
    fetched: computed(() => (ofCharacter() ? character.fetched() : shared.fetched())),
  };
}

// ---- what a browser lists -----------------------------------------------------------

export interface WardrobeListData {
  /** The rows to list. */
  readonly listItems: Signal<TierItem[]>;
  /** Everything an outfit's row may resolve its components against. */
  readonly resolutionPool: Signal<TierItem[]>;
  /** The character's wearable pool (a character's container only; empty otherwise). */
  readonly characterItems: Signal<TierItem[]>;
  readonly loading: Signal<boolean>;
  /** The project tier folded into a character's pool, if any. */
  readonly projectId: Signal<string | null>;
  /** May this view edit, star, duplicate or delete the item? */
  canManage: (item: WardrobeItem) => boolean;
}

/**
 * What a wardrobe browser lists for one container, and who may manage what. A
 * character's container lists their merged pool, only their own garments
 * manageable; a shared one lists exactly its own, every row manageable.
 */
export function injectWardrobeListData(
  container: () => WardrobeContainer | null,
  options: () => { chatId?: string | null; includeArchived: boolean },
): WardrobeListData {
  const isCharacter = computed(() => container()?.scope === 'character');
  const character = injectCharacterWardrobe(() => (isCharacter() ? container()!.id : null), options);
  const shared = injectContainerWardrobe(container, options);
  const sharedIds = computed(() => new Set(shared.items().map((item) => item.id)));
  return {
    listItems: computed(() => (isCharacter() ? character.items() : shared.items())),
    resolutionPool: computed(() => (isCharacter() ? character.items() : shared.resolutionItems())),
    characterItems: character.items,
    loading: computed(() => (isCharacter() ? character.loading() : shared.loading())),
    projectId: computed(() => (isCharacter() ? character.projectId() : null)),
    canManage: (item) => (isCharacter() ? Boolean(item.characterId) : sharedIds().has(item.id)),
  };
}

// ---- folders --------------------------------------------------------------------------

/** One wardrobe's folder tree. */
export function injectWardrobeFolders(container: Reactive<WardrobeContainer | null>): ItemFolders {
  return injectItemFolders('wardrobe', container);
}

/**
 * The folder writes, each against a container named per call. `components`
 * says what an outfit's same-wardrobe pieces do: travel along, get copied, or
 * stay put.
 */
export function injectWardrobeFolderMutations() {
  const folders = injectItemFolderMutations('wardrobe');
  return {
    createFolder: folders.createFolder,
    renameFolder: folders.renameFolder,
    deleteFolder: folders.deleteFolder,
    moveItems: (
      container: WardrobeContainer,
      ids: string[],
      folder: string,
      components?: WardrobeFolderComponentMode,
    ): Promise<WardrobeItem[]> => folders.fileItems('move', container, ids, folder, components),
    copyItems: (
      container: WardrobeContainer,
      ids: string[],
      folder: string,
      components?: 'copy' | 'none',
    ): Promise<WardrobeItem[]> => folders.fileItems('copy', container, ids, folder, components),
  };
}

// ---- what a chat's cast wears ------------------------------------------------------------

export interface ChatOutfit {
  /**
   * One character's worn slots (empty for one the chat has never dressed), or
   * undefined until a snapshot fetched since this view was made has arrived.
   */
  slotsFor: (characterId: string | null) => EquippedSlots | undefined;
}

/**
 * What every character in one chat is wearing. A null chat reads nothing.
 *
 * The snapshot seeds staging that never re-seeds, so a cached copy from an
 * earlier visit must never reach it: someone may have been dressed since (bug
 * 198). The query therefore refetches on every mount, and `slotsFor` answers
 * undefined until that fetch lands.
 */
export function injectChatOutfit(chatId: () => string | null): ChatOutfit {
  const query = injectQuery(() => {
    const chat = chatId();
    return {
      queryKey: queryKeys.wardrobe.outfit(chat ?? 'none'),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ equippedOutfit?: EquippedOutfitState }>(`/api/v1/chats/${chat}?action=outfit`, {
          signal,
          cache: 'no-store',
        });
        return data?.equippedOutfit ?? {};
      },
      enabled: chat !== null,
      refetchOnMount: 'always' as const,
    };
  });
  return {
    slotsFor: (characterId) => {
      const worn = query.data();
      if (!characterId || !worn || !query.isFetchedAfterMount()) return undefined;
      return worn[characterId] ?? EMPTY_EQUIPPED_SLOTS;
    },
  };
}

// ---- dressing instructions -------------------------------------------------------------------

export interface WardrobeInstructions {
  /** The wardrobe's own instructions, or null when it has none. */
  readonly instructions: Signal<string | null>;
  readonly loading: Signal<boolean>;
  /** True once a read has settled for the current container. */
  readonly fetched: Signal<boolean>;
  readonly saving: Signal<boolean>;
  /** Write (non-blank) or clear (null) the file. Resolves true on success. */
  save: (value: string | null) => Promise<boolean>;
}

/**
 * One wardrobe's optional `Wardrobe/instructions.md`. No tier merging: the
 * editor shows each wardrobe exactly its own file, and the cascade is applied
 * by the server when a character dresses themselves. A save writes the
 * server's answer into the cache.
 */
export function injectWardrobeInstructions(container: () => WardrobeContainer | null): WardrobeInstructions {
  const queryClient = inject(QueryClient);
  const saving = signal(false);
  const query = injectQuery(() => {
    const at = container();
    return {
      queryKey: queryKeys.wardrobe.instructions(at ? encodeWardrobeContainer(at) : ''),
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<string | null> => {
        // An unreachable store settles to "no instructions" rather than an
        // error, so the editor still opens on it.
        try {
          const url = wardrobeCollectionActionUrl(at as WardrobeContainer, 'instructions');
          return (await apiFetch<{ instructions?: string | null }>(url, { signal })).instructions ?? null;
        } catch (error) {
          console.warn('[injectWardrobeInstructions] Failed to load dressing instructions', error);
          return null;
        }
      },
      enabled: at !== null,
      // Read on each mount and each change of container, and at no other time
      // (the key is outside `wardrobe.all`).
      staleTime: 0,
    };
  });

  return {
    instructions: computed(() => (container() ? (query.data() ?? null) : null)),
    loading: query.isFetching,
    fetched: computed(() => container() !== null && query.isFetched()),
    saving: saving.asReadonly(),
    save: async (value) => {
      const at = container();
      if (!at) return false;
      saving.set(true);
      try {
        const data = await apiFetch<{ instructions?: string | null }>(wardrobeCollectionActionUrl(at, 'instructions'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instructions: value }),
        });
        queryClient.setQueryData(
          queryKeys.wardrobe.instructions(encodeWardrobeContainer(at)),
          data.instructions ?? null,
        );
        return true;
      } catch (error) {
        console.warn('[injectWardrobeInstructions] Failed to save dressing instructions', error);
        return false;
      } finally {
        saving.set(false);
      }
    },
  };
}

// ---- the pronoun-aware filter -------------------------------------------------------------------

type GuidedItem = { pronounGuidance?: readonly string[] | null };

export interface PronounGuidanceFilter {
  /** The character has standard pronouns, so guidance can hide something. */
  readonly applies: Signal<boolean>;
  /** The switch: on (the default) honours guidance. */
  readonly aware: Signal<boolean>;
  setAware: (next: boolean) => void;
  /** Is the item shown under the current switch? */
  shows: (item: GuidedItem) => boolean;
  /** The items shown under the current switch. */
  offer: <T extends GuidedItem>(items: readonly T[]) => T[];
  /** How many of `items` guidance would hide (whatever the switch says). */
  countHeldBack: (items: readonly GuidedItem[]) => number;
}

/**
 * The pronoun-aware filter for one character: their pronouns (read through
 * the character detail query), a switch that starts on, and the predicate the
 * lists and pickers apply (`fitsPronounGuidance`, the rule the server uses).
 */
export function injectPronounGuidanceFilter(characterId: () => string | null): PronounGuidanceFilter {
  const query = injectQuery(() => {
    const id = characterId();
    return {
      queryKey: queryKeys.characters.detail(id ?? 'none'),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<CharacterResponse>(`/api/v1/characters/${id}`, { signal }),
      enabled: Boolean(id),
    };
  });
  const pronouns = computed(() => (characterId() ? (query.data()?.character?.pronouns ?? null) : null));
  const aware = signal(true);
  const shows = (item: GuidedItem) => !aware() || fitsPronounGuidance(item, pronouns());
  return {
    applies: computed(() => standardPronounSubjectOf(pronouns()) !== null),
    aware: aware.asReadonly(),
    setAware: (next) => aware.set(next),
    shows,
    offer: (items) => items.filter(shows),
    countHeldBack: (items) => items.filter((item) => !fitsPronounGuidance(item, pronouns())).length,
  };
}
