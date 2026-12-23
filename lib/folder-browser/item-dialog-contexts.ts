/**
 * What each window-level item dialog (the Wardrobe's, the Inventory's, the
 * Atlas's, Disguises') may be opened with, and the tier an opener names.
 * Shared by the React providers and the Angular dialog services. Client-safe:
 * pure.
 *
 * @module lib/folder-browser/item-dialog-contexts
 */

import { GENERAL_CONTAINER, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'

/**
 * What `open()` may pass the Wardrobe dialog, so it can preselect a character
 * and surface chat-scoped controls when invoked from the Salon.
 */
export interface WardrobeDialogContext {
  /** Preselect this character in the dialog header dropdown. */
  characterId?: string
  /** When set, the dialog renders the "wearing now" column for this chat. */
  chatId?: string
}

/** What `open()` may pass the Inventory dialog. */
export interface InventoryDialogContext {
  /** Preselect this character. */
  characterId?: string
  /** When set, the dialog shows equip controls and *Carrying now* for this chat. */
  chatId?: string
  /** Browse this project's store (or name the project tier for a character). */
  projectId?: string
  /** Browse this group's store. */
  groupId?: string
}

/** What `open()` may pass the Atlas dialog. */
export interface AtlasDialogContext {
  /** Browse this character's own Atlas. */
  characterId?: string
  /** The chat it was opened from (its project, when it has one, is browsed). */
  chatId?: string
  /** Browse this project's Atlas. */
  projectId?: string
  /** Browse this group's Atlas. */
  groupId?: string
}

/** What `open()` may pass the Disguises dialog. */
export interface DisguisesDialogContext {
  /** Browse this character's own shelf. */
  characterId?: string
  /** The chat it was opened from (its project, when it has one, is browsed). */
  chatId?: string
  /** Browse this project's shelf. */
  projectId?: string
  /** Browse this group's shelf. */
  groupId?: string
}

/**
 * The tier an Atlas or Disguises opener names: a character, a group, a
 * project — and with nothing named (or a chat outside any project), Quilltap
 * General. Pure.
 */
export function itemContainerForContext(
  ctx: Pick<AtlasDialogContext | DisguisesDialogContext, 'characterId' | 'groupId' | 'projectId'> | null | undefined,
): WardrobeContainer {
  if (ctx?.characterId) return { scope: 'character', id: ctx.characterId }
  if (ctx?.groupId) return { scope: 'group', id: ctx.groupId }
  if (ctx?.projectId) return { scope: 'project', id: ctx.projectId }
  return GENERAL_CONTAINER
}

/** Each kind's `open()` context. */
export interface ItemDialogContexts {
  wardrobe: WardrobeDialogContext
  inventory: InventoryDialogContext
  atlas: AtlasDialogContext
  disguises: DisguisesDialogContext
}

/**
 * The tier an Inventory opener names, or null for the dialog's own choice (the
 * first character). A project named with a chat is only the project tier of a
 * character's pool, not a tier to browse. Pure.
 */
export function inventoryContainerForContext(ctx: InventoryDialogContext | null | undefined): WardrobeContainer | null {
  return ctx?.characterId
    ? { scope: 'character', id: ctx.characterId }
    : ctx?.groupId
      ? { scope: 'group', id: ctx.groupId }
      : ctx?.projectId && !ctx.chatId
        ? { scope: 'project', id: ctx.projectId }
        : null
}
