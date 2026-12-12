'use client'

/**
 * A character's pictures on the Aurora character page (the Photos card):
 * its **Photo Album** and its **Avatar Rolls**, each a Library view
 * (`characterAlbumView`, `avatarRollsView`) in the one `LibraryBrowser`, and
 * the wardrobe items' pictures under them (`WardrobeImagesSection`, which
 * belongs to the item families).
 *
 * All three start collapsed, so a character in long service does not push
 * the page down with hundreds of pictures; a stat link to the card's anchor
 * opens the album. The rolls are hidden until the avatar cache has drawn
 * something for the character.
 *
 * @module components/images/embedded-gallery/EmbeddedPhotoGallery
 */

import { useMemo, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { useAnchorReveal } from '@/hooks/useAnchorReveal'
import { LibraryBrowser } from '@/components/library/LibraryBrowser'
import { useLibrarySource } from '@/components/library/useLibrarySource'
import { avatarRollsView, characterAlbumView } from '@/lib/library/views'
import { WardrobeImagesSection } from './WardrobeImagesSection'
import type { EmbeddedPhotoGalleryProps } from './types'

/** The wardrobe pictures' tile size (its own grid). */
const WARDROBE_THUMBNAIL_SIZE = 120

function SectionToggle({
  label,
  count,
  expanded,
  onToggle,
}: {
  label: string
  count: string
  expanded: boolean
  onToggle: () => void
}) {
  return (
    <button type="button" onClick={onToggle} className="flex w-full items-center gap-2 text-left" aria-expanded={expanded}>
      <Icon name={expanded ? 'chevron-down' : 'chevron-right'} className="w-4 h-4 qt-text-secondary" />
      <span className="qt-text-label">{label}</span>
      <span className="qt-text-label-xs">{count}</span>
    </button>
  )
}

export function EmbeddedPhotoGallery({
  entityId,
  entityName,
  onAvatarChange,
  onRefresh,
  revealAnchor,
}: EmbeddedPhotoGalleryProps) {
  const [albumExpanded, setAlbumExpanded] = useState(false)
  const [rollsExpanded, setRollsExpanded] = useState(false)
  useAnchorReveal(revealAnchor, () => setAlbumExpanded(true))

  const albumView = useMemo(() => characterAlbumView(entityId), [entityId])
  const rollsView = useMemo(() => avatarRollsView(entityId), [entityId])
  // The counts the collapsed headers show; the browsers below read the same queries.
  const album = useLibrarySource(albumView)
  const rolls = useLibrarySource(rollsView)
  const albumCount = album.entries.length
  const rollCount = rolls.entries.length

  const avatarChanged = () => {
    onAvatarChange?.(null)
    onRefresh?.()
  }

  return (
    <div>
      <SectionToggle
        label="Photo Album"
        count={`${albumCount} photo${albumCount === 1 ? '' : 's'}`}
        expanded={albumExpanded}
        onToggle={() => setAlbumExpanded((prev) => !prev)}
      />
      {albumExpanded && (
        <div className="mt-4">
          <LibraryBrowser view={albumView} onAvatarChange={avatarChanged} />
        </div>
      )}

      {(rolls.listingLoading || rollCount > 0) && (
        <section className="mt-8 border-t qt-border-default pt-6">
          <SectionToggle
            label="Avatar Rolls"
            count={rolls.listingLoading ? '…' : `${rollCount} plate${rollCount === 1 ? '' : 's'}`}
            expanded={rollsExpanded}
            onToggle={() => setRollsExpanded((prev) => !prev)}
          />
          <p className="qt-text-label-xs mt-1 ml-6">
            Portraits the house has already developed for {entityName} — one plate per configuration of outfit,
            provider and model, kept so the same sitting need never be paid for twice. Keep one in the album, hang it
            as the portrait, take a copy away, or discard it and let the next sitting be drawn afresh.
          </p>
          {rollsExpanded && (
            <div className="mt-4">
              <LibraryBrowser view={rollsView} onAvatarChange={avatarChanged} />
            </div>
          )}
        </section>
      )}

      <WardrobeImagesSection
        characterId={entityId}
        entityName={entityName}
        onRefresh={onRefresh}
        thumbnailSize={WARDROBE_THUMBNAIL_SIZE}
      />
    </div>
  )
}
