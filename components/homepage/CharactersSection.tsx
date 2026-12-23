'use client'

/**
 * CharactersSection
 *
 * The company: a wall of portraits, favourites first and then the most
 * called-upon, two rows deep. The width decides how many fit; the last place
 * goes to a tile for everyone else.
 */

import { useMemo, useRef, useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { Icon } from '@/components/ui/icon'
import { useQuickHide } from '@/components/providers/quick-hide-provider'
import { CharacterCard } from './CharacterCard'
import { DEFAULT_COLUMNS, measureWallColumns, wallLayout } from '@/lib/ui/home/character-wall'
import type { CharactersSectionProps } from './types'

export function CharactersSection({ characters, total }: CharactersSectionProps) {
  const { shouldHideByIds } = useQuickHide()
  const wallRef = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(DEFAULT_COLUMNS)

  // Filter out hidden characters
  const visibleCharacters = useMemo(
    () => characters.filter(character => !shouldHideByIds(character.tags || [])),
    [characters, shouldHideByIds]
  )

  const measure = useCallback(() => {
    const wall = wallRef.current
    if (!wall) return
    const next = measureWallColumns(wall)
    if (next !== null) setColumns(next)
  }, [])

  useEffect(() => {
    const wall = wallRef.current
    if (!wall) return

    measure()

    // ResizeObserver may not be available in test environments
    if (typeof ResizeObserver === 'undefined') return

    const resizeObserver = new ResizeObserver(measure)
    resizeObserver.observe(wall)
    return () => resizeObserver.disconnect()
  }, [measure])

  // With quick-hide concealing someone, a head count would give them away.
  const nothingHidden = visibleCharacters.length === characters.length
  const hiddenFromWall = total - characters.length

  const { shownCount, overflowing, lastRow } = wallLayout(columns, visibleCharacters.length, hiddenFromWall)
  const shown = visibleCharacters.slice(0, shownCount)

  return (
    <section className="qt-homepage-section" data-section="characters">
      <div className="qt-homepage-section-header">
        <h2 className="qt-homepage-section-title">The Company</h2>
        <Link href="/aurora" className="qt-homepage-section-link">
          View all &rarr;
        </Link>
      </div>
      <div ref={wallRef} className="qt-homepage-section-content">
        {visibleCharacters.length === 0 ? (
          <div className="qt-homepage-empty">
            <p className="qt-card-subtitle">No one has been engaged as yet.</p>
            <Link href="/aurora" className="text-sm qt-text-brand hover:underline">
              Make a character&rsquo;s acquaintance
            </Link>
          </div>
        ) : (
          <div className="qt-characters-grid">
            {shown.map((character, index) => (
              <CharacterCard
                key={character.id}
                character={character}
                align={index % columns >= columns / 2 ? 'end' : 'start'}
                placement={Math.floor(index / columns) < lastRow ? 'above' : 'below'}
              />
            ))}
            {overflowing && (
              <Link href="/aurora" className="qt-character-card" data-kind="all">
                <span className="qt-character-card-more">
                  <Icon name="characters" className="w-6 h-6" />
                </span>
                <span className="qt-character-card-name">
                  {nothingHidden ? `All ${total}` : 'Everyone'}
                </span>
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
