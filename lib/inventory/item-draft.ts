/**
 * The Inventory object editor's draft: what its fields hold, which of them an
 * instance inherits from its archetype, and the body a save sends. Shared by
 * the React and the Angular editors. Client-safe: pure.
 *
 * @module lib/inventory/item-draft
 */

import type { InventoryInheritableField, ResolvedInventoryItem } from '@/lib/schemas/inventory.types'
import { parseJsonOr } from '@/lib/utils/safe-json'

/** Metadata is a JSON object: not an array, not a bare value. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** The body the editor sends for a create or an edit. */
export type InventoryItemBody = Partial<
  Pick<
    ResolvedInventoryItem,
    | 'kind'
    | 'name'
    | 'title'
    | 'description'
    | 'imageDescription'
    | 'showInAvatar'
    | 'equippedByDefault'
    | 'maxEquipped'
    | 'canCopy'
    | 'isArchetype'
    | 'itemIds'
    | 'emoji'
    | 'svg'
    | 'metadata'
    | 'folder'
    | 'imageFileId'
  >
> & { archived?: boolean }

export type InventoryDraft = {
  name: string
  title: string
  description: string
  imageDescription: string
  showInAvatar: boolean
  equippedByDefault: boolean
  maxEquipped: number
  canCopy: boolean
  isArchetype: boolean
  emoji: string
  svg: string
  folder: string
  metadataText: string
  itemIds: string[]
}

/** The archetype field each draft field may inherit. */
export const INVENTORY_DRAFT_FIELD: Partial<Record<keyof InventoryDraft, InventoryInheritableField>> = {
  name: 'name',
  title: 'title',
  description: 'description',
  imageDescription: 'imageDescription',
  showInAvatar: 'showInAvatar',
  equippedByDefault: 'equippedByDefault',
  maxEquipped: 'maxEquipped',
  canCopy: 'canCopy',
  emoji: 'emoji',
  svg: 'svg',
  metadataText: 'metadata',
}

export function inventoryDraftOf(item: ResolvedInventoryItem | null, mode: 'item' | 'kit' | 'archetype', folder: string): InventoryDraft {
  return {
    name: item?.name ?? '',
    title: item?.title ?? '',
    description: item?.description ?? '',
    imageDescription: item?.imageDescription ?? '',
    showInAvatar: item?.showInAvatar ?? false,
    equippedByDefault: item?.equippedByDefault ?? false,
    maxEquipped: item?.maxEquipped ?? 1,
    canCopy: item?.canCopy ?? false,
    isArchetype: item?.isArchetype ?? mode === 'archetype',
    emoji: item?.emoji ?? '',
    svg: item?.svg ?? '',
    folder: item?.folder ?? folder,
    metadataText: item && Object.keys(item.metadata ?? {}).length > 0 ? JSON.stringify(item.metadata, null, 2) : '',
    itemIds: item?.itemIds ?? [],
  }
}

const orNull = (value: string): string | null => (value.trim() ? value.trim() : null)

/** The fields an instance inherits when its editor opens: every one it does not override. */
export function inheritedFieldsOf(item: ResolvedInventoryItem | null): Set<InventoryInheritableField> {
  if (!item?.parentId) return new Set()
  const overridden = new Set(item.overriddenFields ?? [])
  return new Set(Object.values(INVENTORY_DRAFT_FIELD).filter((f): f is InventoryInheritableField => !!f && !overridden.has(f)))
}

/** The body a save sends, or null when the metadata is not a JSON object. */
export function inventoryItemBody({
  draft,
  item,
  isKit,
  inherit,
  touched,
}: {
  draft: InventoryDraft
  /** null to create. */
  item: ResolvedInventoryItem | null
  isKit: boolean
  /** The fields that follow the archetype. */
  inherit: ReadonlySet<InventoryInheritableField>
  /** The fields edited here. */
  touched: ReadonlySet<keyof InventoryDraft>
}): InventoryItemBody | null {
  let metadata: Record<string, unknown> | undefined
  if (draft.metadataText.trim()) {
    const parsed = parseJsonOr<Record<string, unknown> | null>(draft.metadataText, null, isJsonObject)
    if (!parsed) return null
    metadata = parsed
  }
  const full: InventoryItemBody = {
    name: draft.name.trim(),
    title: orNull(draft.title),
    description: orNull(draft.description),
    imageDescription: orNull(draft.imageDescription),
    showInAvatar: draft.showInAvatar,
    equippedByDefault: draft.equippedByDefault,
    maxEquipped: Math.max(1, Math.min(999, Math.round(draft.maxEquipped) || 1)),
    canCopy: draft.canCopy,
    emoji: orNull(draft.emoji),
    svg: orNull(draft.svg),
    metadata: metadata ?? {},
    folder: draft.folder,
  }
  if (!item) {
    return { ...full, kind: isKit ? 'kit' : 'item', isArchetype: !isKit && draft.isArchetype, itemIds: isKit ? draft.itemIds : [] }
  }
  if (!item.parentId) {
    return { ...full, ...(item.kind !== 'kit' && { isArchetype: draft.isArchetype }), ...(isKit && { itemIds: draft.itemIds }) }
  }
  // An instance sends only the fields it overrides that were edited here.
  const body: InventoryItemBody = { folder: draft.folder }
  for (const [key, field] of Object.entries(INVENTORY_DRAFT_FIELD) as Array<[keyof InventoryDraft, InventoryInheritableField]>) {
    if (inherit.has(field) || !touched.has(key)) continue
    ;(body as Record<string, unknown>)[field] = (full as Record<string, unknown>)[field]
  }
  return body
}
