'use client'

/**
 * Row actions for a wardrobe list — star, archive, draw a picture, delete,
 * duplicate (into the same folder) — plus the open/closed state of the overlays they summon (the
 * item editor, the move/copy dialog, the move/copy-to-folder picker and the
 * full-screen picture, all from the shared `useItemOverlays`).
 *
 * Every item is addressed through `containerForListedItem` when the browsed
 * wardrobe is a character's merged view (so a borrowed group or project item
 * is addressed through its own wardrobe, never through General), and through
 * the browsed container otherwise. Writes go through one `useMutation` whose
 * success invalidates `queryKeys.wardrobe.lists` (and, in chat, the chat's
 * outfit), so every list showing the item refreshes.
 *
 * The row menu's **Pronoun guidance** entry calls `requestPronounGuidance`: a
 * leaf, or an outfit none of whose pieces would change, is written at once;
 * otherwise `guidancePrompt` is set and `PronounGuidanceScopeDialog` asks
 * whether the pieces follow. The write is one `?action=pronoun-guidance`
 * request, the change sent as a delta and computed on the server.
 *
 * @module components/wardrobe/hooks/useWardrobeItemActions
 */

import { useCallback, useState } from 'react'
import { useItemOverlays } from '@/components/item-browser/useItemOverlays'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { fetchJson } from '@/lib/fetch-helpers'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { isComposite } from '@/lib/schemas/wardrobe.types'
import type {
  PronounGuidanceChange,
  PronounGuidanceComponentMode,
  WardrobeItem,
} from '@/lib/schemas/wardrobe.types'
import { pluralize } from '@/lib/folder-browser/view'
import { standardPronounLabel } from '@/lib/characters/pronoun-presets'
import { applyPronounGuidanceChange, pronounGuidancePieces } from '@/lib/wardrobe/pronoun-guidance'
import { generateWardrobeItemImage } from '@/lib/wardrobe/item-images-client'
import {
  containerForListedItem,
  encodeWardrobeContainer,
  wardrobeCollectionActionUrl,
  wardrobeItemUrl,
  type ListedWardrobeItem,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container'
import type { ConfirmFn } from '@/lib/alert'
import { getErrorMessage } from '@/lib/error-utils'

export type EditorRequest =
  | { kind: 'edit'; item: WardrobeItem }
  | {
      kind: 'create'
      mode: 'single' | 'bundle'
      componentItemIds: string[]
      /** The folder being browsed — where the editor files the new item by default. */
      folder?: string
    }

export interface UseWardrobeItemActionsOptions {
  /** The wardrobe being browsed (null while nothing is selected). */
  container: WardrobeContainer | null
  /** Chat context, so a mutation can refresh what its characters wear. */
  chatId: string | null
  requestConfirmation: ConfirmFn
}

/** What the list knows when the row menu asks for a guidance change. */
export interface PronounGuidanceRequestContext {
  /** Every item the row can resolve components against (other wardrobes' included). */
  pool: readonly ListedWardrobeItem[]
  /** The Pronoun-aware list's predicate, when it is in force (character view). */
  shows?: (item: { pronounGuidance?: readonly string[] | null }) => boolean
}

/** An outfit's guidance change waiting on "and the pieces?". */
export interface PronounGuidancePrompt {
  item: ListedWardrobeItem
  change: PronounGuidanceChange
  /** Same-wardrobe pieces whose guidance would actually change. */
  changing: number
  /** Components living in another wardrobe (left alone). */
  elsewhere: number
  /** The Pronoun-aware list would drop the outfit after the change. */
  hidesItem: boolean
  /** …or at least one of the pieces that would change. */
  hidesPieces: boolean
}

/** The toast for a guidance change, in the house voice. */
function pronounGuidanceToast(
  title: string,
  change: PronounGuidanceChange,
  componentsChanged: number,
  hidden: boolean,
): string {
  const what =
    change.op === 'add'
      ? `"${title}" is henceforth cut for ${standardPronounLabel(change.subject)}`
      : change.op === 'remove'
        ? `"${title}" is no longer cut for ${standardPronounLabel(change.subject)}`
        : `"${title}" is now offered to one and all`
  const pieces = componentsChanged > 0 ? `, and ${pluralize(componentsChanged, 'piece')} with it` : ''
  const retired = hidden
    ? `. ${componentsChanged > 0 ? 'Some of these retire' : 'It retires'} from the present list, which is keeping to this character's pronouns`
    : ''
  return `${what}${pieces}${retired}`
}

interface ItemResponse {
  wardrobeItem?: WardrobeItem
  componentsChanged?: number
}

interface ItemRequest {
  url: string
  method: 'POST' | 'PUT' | 'DELETE'
  body?: unknown
}

export function useWardrobeItemActions({
  container,
  chatId,
  requestConfirmation,
}: UseWardrobeItemActionsOptions) {
  const queryClient = useQueryClient()
  const isCharacterScope = container?.scope === 'character'

  // The editor, the folder picker, the transfer dialog and the picture viewer.
  // The "and the pieces?" prompt counts as an overlay, so the hosting dialog
  // does not take a click inside it for a click outside (bug 229).
  const [guidancePrompt, setGuidancePrompt] = useState<PronounGuidancePrompt | null>(null)
  const overlays = useItemOverlays<ListedWardrobeItem, EditorRequest>(guidancePrompt !== null)
  const { openEditorWith, openTransfer, openImageView } = overlays
  const [updatingDefaultId, setUpdatingDefaultId] = useState<string | null>(null)
  // Every item whose picture is being drawn right now. A set, not one id: two
  // rows may each have a commission out.
  const [generatingImageIds, setGeneratingImageIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  )

  /**
   * Re-read every wardrobe list and folder tree (an item's folder may be new),
   * and in chat the worn snapshot.
   */
  const refresh = useCallback(async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.lists }),
      queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.folderLists }),
      chatId
        ? queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.outfit(chatId) })
        : Promise.resolve(),
    ])
  }, [queryClient, chatId])

  const mutation = useMutation({
    mutationFn: async ({ url, method, body }: ItemRequest) => {
      const result = await fetchJson<ItemResponse>(url, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      })
      if (!result.ok) throw new Error(result.error || 'The wardrobe would not oblige')
      return result.data
    },
    onSuccess: () => refresh(),
  })
  const { mutateAsync } = mutation

  /** Run one item request for its answer; toast and resolve null on failure. */
  const sendFor = useCallback(
    async (request: ItemRequest, failure: string): Promise<ItemResponse | null> => {
      try {
        return (await mutateAsync(request)) ?? {}
      } catch (error) {
        showErrorToast(error instanceof Error && error.message ? error.message : failure)
        return null
      }
    },
    [mutateAsync],
  )

  /** Run one item request; toast and resolve false on failure. */
  const send = useCallback(
    async (request: ItemRequest, failure: string): Promise<boolean> =>
      (await sendFor(request, failure)) !== null,
    [sendFor],
  )

  /** The container an item's routes live under, from this view. */
  const addressOf = useCallback(
    (item: ListedWardrobeItem): WardrobeContainer | null =>
      isCharacterScope ? containerForListedItem(item) : container,
    [isCharacterScope, container],
  )

  const toggleDefault = useCallback(
    async (item: WardrobeItem) => {
      const home = addressOf(item)
      if (!home) return
      setUpdatingDefaultId(item.id)
      try {
        await send(
          { url: wardrobeItemUrl(home, item.id), method: 'PUT', body: { isDefault: !item.isDefault } },
          'Failed to update item',
        )
      } finally {
        setUpdatingDefaultId(null)
      }
    },
    [addressOf, send],
  )

  /**
   * Archive or restore one garment. Archiving hides it from the pickers and
   * the outfit-selection LLM's candidates; it does NOT strip it off anyone
   * already wearing it, and nobody may put it back on until it is restored.
   */
  const toggleArchived = useCallback(
    async (item: WardrobeItem) => {
      const home = addressOf(item)
      if (!home) return
      await send(
        { url: wardrobeItemUrl(home, item.id), method: 'PUT', body: { archived: !item.archivedAt } },
        'Failed to update item',
      )
    },
    [addressOf, send],
  )

  const remove = useCallback(
    async (item: WardrobeItem) => {
      const home = addressOf(item)
      if (!home) return
      const confirmed = await requestConfirmation({
        body: `Delete "${item.title}"? This cannot be undone.`,
        confirmLabel: 'Delete item',
        tone: 'danger',
      })
      if (!confirmed) return
      if (await send({ url: wardrobeItemUrl(home, item.id), method: 'DELETE' }, 'Failed to delete item')) {
        showSuccessToast(`Deleted "${item.title}"`)
      }
    },
    [addressOf, send, requestConfirmation],
  )

  /**
   * Duplicate is offered only for manageable items, so the copy stays where
   * the original lives. The server's `?action=duplicate` picks the "(copy)"
   * title and copies composite references verbatim — member items are not
   * cloned.
   */
  const duplicate = useCallback(
    async (item: WardrobeItem) => {
      const home = addressOf(item)
      if (!home) return
      const body = { itemId: item.id }
      if (await send({ url: wardrobeCollectionActionUrl(home, 'duplicate'), method: 'POST', body }, 'Failed to duplicate item')) {
        showSuccessToast(`Duplicated "${item.title}"`)
      }
    },
    [addressOf, send],
  )

  /**
   * Tick, untick or clear one pronoun set on an item — and, with
   * `components: 'apply'`, on an outfit's same-wardrobe pieces. The server
   * works out which pieces and answers how many it changed. `hidden` says the
   * Pronoun-aware list will now drop something, so the toast can say why.
   */
  const changePronounGuidance = useCallback(
    async (
      item: ListedWardrobeItem,
      change: PronounGuidanceChange,
      components: PronounGuidanceComponentMode,
      hidden = false,
    ) => {
      const home = addressOf(item)
      if (!home) return
      const body = { itemIds: [item.id], change, components }
      const result = await sendFor(
        { url: wardrobeCollectionActionUrl(home, 'pronoun-guidance'), method: 'POST', body },
        'The guidance would not take',
      )
      if (result) {
        showSuccessToast(pronounGuidanceToast(item.title, change, result.componentsChanged ?? 0, hidden))
      }
    },
    [addressOf, sendFor],
  )

  /**
   * The row menu's entry. A leaf, or an outfit none of whose pieces would
   * change, is written at once; otherwise the prompt is raised. The pieces are
   * `pronounGuidancePieces` over the pool's items in the outfit's own
   * wardrobe — the walk the server repeats over its own read.
   */
  const requestPronounGuidance = useCallback(
    (item: ListedWardrobeItem, change: PronounGuidanceChange, context: PronounGuidanceRequestContext) => {
      const { shows } = context
      const hides = (i: { pronounGuidance?: readonly string[] | null }): boolean =>
        Boolean(shows) &&
        shows!(i) &&
        !shows!({ pronounGuidance: applyPronounGuidanceChange(i.pronounGuidance, change) })
      const hidesItem = hides(item)
      if (!isComposite(item)) {
        void changePronounGuidance(item, change, 'none', hidesItem)
        return
      }
      // An item's wardrobe is the one its origin names; without one, the one
      // this view addresses it through.
      const wardrobeOf = (i: ListedWardrobeItem): string | null => {
        const home = i.origin ? containerForListedItem(i) : addressOf(i)
        return home ? encodeWardrobeContainer(home) : null
      }
      const own = wardrobeOf(item)
      const sameWardrobe = context.pool.filter((i) => wardrobeOf(i) === own)
      const { pieces, changing } = pronounGuidancePieces([item], sameWardrobe, change)
      if (changing.length === 0) {
        void changePronounGuidance(item, change, 'none', hidesItem)
        return
      }
      const sameIds = new Set(sameWardrobe.map((i) => i.id))
      const referenced = new Set([item, ...pieces].flatMap((i) => i.componentItemIds))
      const elsewhere = context.pool.filter((i) => referenced.has(i.id) && !sameIds.has(i.id)).length
      setGuidancePrompt({
        item,
        change,
        changing: changing.length,
        elsewhere,
        hidesItem,
        hidesPieces: changing.some(hides),
      })
    },
    [addressOf, changePronounGuidance],
  )

  /** Answer the prompt: the pieces too, the outfit alone, or (null) nothing. */
  const answerGuidancePrompt = useCallback(
    (components: PronounGuidanceComponentMode | null) => {
      const prompt = guidancePrompt
      setGuidancePrompt(null)
      if (!prompt || components === null) return
      const hidden = prompt.hidesItem || (components === 'apply' && prompt.hidesPieces)
      void changePronounGuidance(prompt.item, prompt.change, components, hidden)
    },
    [guidancePrompt, changePronounGuidance],
  )

  /** Draw a picture with the designated wardrobe profile (no picker — the editor has that). */
  const generateImage = useCallback(
    async (item: WardrobeItem) => {
      const home = addressOf(item)
      if (!home || generatingImageIds.has(item.id)) return
      setGeneratingImageIds((prev) => new Set(prev).add(item.id))
      try {
        const result = await generateWardrobeItemImage(item.id, home)
        showSuccessToast(
          result.rerouted
            ? `A portrait of "${item.title}" is hung — drawn at the uncensored desk`
            : `A portrait of "${item.title}" is hung`,
        )
        void queryClient.invalidateQueries({ queryKey: queryKeys.wardrobe.images(item.id) })
        await refresh()
      } catch (error) {
        showErrorToast(getErrorMessage(error, 'Failed to generate a picture'))
      } finally {
        setGeneratingImageIds((prev) => {
          const next = new Set(prev)
          next.delete(item.id)
          return next
        })
      }
    },
    [addressOf, generatingImageIds, queryClient, refresh],
  )

  /** Open a row's current picture full screen, addressed through the wardrobe it hangs in. */
  const openImage = useCallback(
    (item: ListedWardrobeItem) => {
      const home = addressOf(item)
      if (!home || !item.imageFileId) return
      openImageView({ item, container: home })
    },
    [addressOf, openImageView],
  )

  const openEditor = useCallback((item: WardrobeItem) => openEditorWith({ kind: 'edit', item }), [openEditorWith])
  const openCreate = useCallback(
    (mode: 'single' | 'bundle', componentItemIds: string[] = [], opts?: { folder?: string }) =>
      openEditorWith({ kind: 'create', mode, componentItemIds, folder: opts?.folder }),
    [openEditorWith],
  )
  const move = useCallback((item: ListedWardrobeItem) => openTransfer(item, 'move'), [openTransfer])
  const copy = useCallback((item: ListedWardrobeItem) => openTransfer(item, 'copy'), [openTransfer])

  return {
    // overlay state: editor, folderPicker, transfer, imageView, overlayOpen
    // and their open / close handlers
    ...overlays,
    // row state
    updatingDefaultId,
    generatingImageIds,
    guidancePrompt,
    // handlers
    requestPronounGuidance,
    answerGuidancePrompt,
    toggleDefault,
    toggleArchived,
    remove,
    duplicate,
    generateImage,
    openImage,
    openEditor,
    openCreate,
    move,
    copy,
    addressOf,
    refresh,
    /** Ask the operator to confirm (the folder delete uses it too). */
    confirm: requestConfirmation,
  }
}

export type WardrobeItemActions = ReturnType<typeof useWardrobeItemActions>
