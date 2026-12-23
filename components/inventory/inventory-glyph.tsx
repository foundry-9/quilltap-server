'use client'

/**
 * An Inventory object's glyph and picture.
 *
 * The glyph is what every row, chip and pane shows: the object's SVG, else
 * its emoji, else a default glyph (or, where asked, an abbreviation of its
 * name), drawn through the shared `<Glyph>` — so a monochrome SVG follows the
 * text colour and nothing inside any SVG can run. **Never the picture** — the
 * picture is for choosing (spec §2), shown only by `InventoryPicture` in the
 * pickers, the editor and the viewer.
 *
 * @module components/inventory/inventory-glyph
 */

import { Icon } from '@/components/ui/icon'
import { Glyph, glyphDrawMode } from '@/components/ui/glyph'
import { inventoryAbbreviation } from '@/lib/inventory/display'
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types'

type GlyphItem = Pick<ResolvedInventoryItem, 'svg' | 'emoji' | 'kind' | 'name' | 'title'>

export { inventoryAbbreviation }

const TEST_ID = {
  mask: 'inventory-glyph-svg',
  image: 'inventory-glyph-svg',
  emoji: 'inventory-glyph-emoji',
} as const

export function InventoryGlyph({
  item,
  size = 'md',
  fallback = 'icon',
}: {
  item: GlyphItem
  size?: 'sm' | 'md'
  /** What to draw with neither SVG nor emoji: the default icon, or the name's abbreviation. */
  fallback?: 'icon' | 'abbreviation'
}) {
  const mode = glyphDrawMode(item.svg, item.emoji)
  if (mode !== 'fallback') {
    return <Glyph svg={item.svg} emoji={item.emoji} size={size} data-testid={TEST_ID[mode]} />
  }
  const box = size === 'sm' ? 'w-5 h-5 text-sm' : 'w-8 h-8 text-lg'
  if (fallback === 'abbreviation') {
    return (
      <span
        className={`${box} flex-shrink-0 inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted qt-text-secondary font-semibold text-[10px] leading-none`}
        aria-hidden
        data-testid="inventory-glyph-abbreviation"
      >
        {inventoryAbbreviation(item.title || item.name)}
      </span>
    )
  }
  return (
    <span className={`${box} flex-shrink-0 inline-flex items-center justify-center qt-text-secondary`} aria-hidden data-testid="inventory-glyph-default">
      <Icon name={item.kind === 'kit' ? 'layers' : 'tag'} className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-5 h-5'} />
    </span>
  )
}

/** The object's current picture, for choosing — or its glyph when it has none. */
export function InventoryPicture({ item, size = 48 }: { item: GlyphItem & Pick<ResolvedInventoryItem, 'imageFileId'>; size?: number }) {
  if (!item.imageFileId) {
    return (
      <span
        className="inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted flex-shrink-0"
        style={{ width: size, height: size }}
      >
        <InventoryGlyph item={item} />
      </span>
    )
  }
  return (
    <img
      src={`/api/v1/files/${item.imageFileId}?action=thumbnail`}
      alt={`Picture of ${item.title || item.name}`}
      className="rounded border qt-border-default object-cover flex-shrink-0"
      style={{ width: size, height: size }}
      data-testid="inventory-picture"
    />
  )
}
