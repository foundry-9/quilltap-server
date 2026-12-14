'use client'

/**
 * GroupMembershipBadge
 *
 * The one badge for a character's membership in a group: a pill with the
 * group's glyph (its SVG, else its emoji) on a swatch of its color, then its name. Its Quilltap tooltip
 * carries the name, an excerpt of the description and an optional note; it
 * never sets a native `title`. Drawn on the Aurora character header and the
 * home page's portrait card.
 */

import type { CSSProperties } from 'react'
import Link from 'next/link'
import { Tooltip } from '@/components/ui/Tooltip'
import { Glyph } from '@/components/ui/glyph'
import type { GroupBadge } from '@/lib/groups/group-badge.types'

interface GroupMembershipBadgeProps {
  group: GroupBadge
  /** Where the badge leads; a plain span without one. */
  href?: string
  /** An optional last line of the tooltip. */
  note?: string
}

export function GroupMembershipBadge({ group, href, note }: GroupMembershipBadgeProps) {
  const description = group.description?.trim()
  const content = (
    <span className="qt-tooltip-body">
      <span className="qt-tooltip-title block">{group.name}</span>
      {description && <span className="block">{description}</span>}
      {note && <span className="qt-tooltip-hint block">{note}</span>}
    </span>
  )

  // The swatch reads its colour from one variable, so a theme keeps the lever.
  const swatchStyle = group.color ? ({ '--qt-group-color': group.color } as CSSProperties) : undefined
  const inner = (
    <>
      <span className="qt-group-badge-swatch" style={swatchStyle} aria-hidden="true">
        <Glyph svg={group.iconSvg} emoji={group.icon} size="inherit" />
      </span>
      <span className="qt-group-badge-name">{group.name}</span>
    </>
  )

  return (
    <Tooltip content={content}>
      {href ? (
        <Link href={href} className="qt-group-badge" data-group-id={group.id}>
          {inner}
        </Link>
      ) : (
        <span className="qt-group-badge" data-group-id={group.id}>
          {inner}
        </span>
      )}
    </Tooltip>
  )
}
