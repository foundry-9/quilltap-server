'use client'

/**
 * CharacterCard
 *
 * One portrait on the home page's wall. Clicking it opens the workspace's New
 * Chat dialog (or, outside the workspace, the `/salon/new` page) seeded with
 * this character. Resting on it, or tabbing to it, opens a small card with the
 * character's title and model, the groups they belong to, the progressions
 * under way, a way back into their latest conversation, and the door to their
 * page. Design of record:
 * `docs/developer/features/complete/portrait-card-groups-progressions.md`.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, FocusEvent, KeyboardEvent } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Avatar from '@/components/ui/Avatar'
import { Icon } from '@/components/ui/icon'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { useQuickHide } from '@/components/providers/quick-hide-provider'
import { ProviderModelBadge } from '@/components/ui/ProviderModelBadge'
import { Tooltip } from '@/components/ui/Tooltip'
import { GroupMembershipBadge } from '@/components/characters/GroupMembershipBadge'
import { useConnectionProfiles } from '@/hooks/useConnectionProfiles'
import { characterPageHref } from '@/lib/characters/page-sections'
import { compareTitles } from '@/lib/utils/title-sort'
import {
  deriveProgression,
  progressionPlaceholders,
  renderProgressionCardLine,
  renderProgressionSummaryLine,
  type DerivedProgression,
} from '@/lib/progressions/engine'
import type { Progression } from '@/lib/progressions/schema'
import type { HomepageCharacter } from '@/lib/services/home-data.types'

/** How long the pointer rests before the card opens, so a pass across the wall opens nothing. */
const HOVER_OPEN_DELAY_MS = 180
/** Group badges shown before the rest fold into one "+N" badge. */
const MAX_GROUP_BADGES = 6
/** Progressions listed before the rest fold into "and N more under way". */
const MAX_PROGRESSION_ROWS = 3
/** Room, in px, the card keeps from every edge it can be seen within (0.5 rem). */
const VIEWPORT_MARGIN_PX = 8

/** Where this opening of the card sits, after it has measured itself once. */
interface CardFit {
  /** Horizontal shift in px (positive = right) that brings the card back on screen. */
  nudge: number
  /** Vertical shift in px (positive = down), when neither side of the portrait has room. */
  nudgeY: number
  /** The vertical side, when the wall's choice would cross the visible edge. */
  placement: 'above' | 'below' | null
}

const NO_FIT: CardFit = { nudge: 0, nudgeY: 0, placement: null }

interface Bounds {
  top: number
  right: number
  bottom: number
  left: number
}

/**
 * The part of the window `element` can actually be seen in: the viewport,
 * narrowed by every ancestor that clips its overflow (the workspace pane's
 * scroller, a split pane). A card past those edges is cut off as surely as
 * one past the window's.
 */
function visibleBounds(element: Element): Bounds {
  const bounds: Bounds = { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if (style.overflowX === 'visible' && style.overflowY === 'visible') continue
    const rect = node.getBoundingClientRect()
    if (rect.width === 0 && rect.height === 0) continue
    bounds.top = Math.max(bounds.top, rect.top)
    bounds.left = Math.max(bounds.left, rect.left)
    bounds.right = Math.min(bounds.right, rect.right)
    bounds.bottom = Math.min(bounds.bottom, rect.bottom)
  }
  return bounds
}

interface ActiveProgression {
  id: string
  progression: Progression
  derived: DerivedProgression
}

/** The progressions under way at `nowMs`, soonest end first; open-ended ones (endMs Infinity) last, by name. */
function activeProgressions(progressions: HomepageCharacter['progressions'], nowMs: number): ActiveProgression[] {
  return Object.entries(progressions ?? {})
    .map(([id, progression]) => ({ id, progression, derived: deriveProgression(id, progression, nowMs) }))
    .filter((entry) => entry.derived.state === 'active')
    .sort((a, b) =>
      a.derived.endMs === b.derived.endMs
        ? compareTitles(a.progression.name, b.progression.name)
        : a.derived.endMs < b.derived.endMs
          ? -1
          : 1,
    )
}

/**
 * One progression under way: name, slim meter, progress line; the summary in
 * its tooltip. An open-ended one has nothing to fill, so no meter: just the
 * time since it began.
 */
function ProgressionRow({ entry, characterName }: { entry: ActiveProgression; characterName: string }) {
  const { progression: p, derived: d } = entry
  const values = progressionPlaceholders(p, d)
  const percent = Math.round(d.percentClamped)
  const tooltip = (
    <span className="qt-tooltip-body">
      {!p.public && <span className="block">Private: only {characterName} is told of this.</span>}
      <span className="block">{renderProgressionSummaryLine(p, d)}</span>
      <span className="qt-tooltip-hint block">
        {d.openEnded ? <>Since {values.start}</> : <>{values.start} &rarr; {values.end}</>}
      </span>
    </span>
  )
  return (
    <li className="qt-character-card-progression" data-private={p.public ? undefined : 'true'}>
      <Tooltip content={tooltip}>
        <span className="qt-character-card-progression-body">
          <span className="qt-character-card-progression-name">
            {!p.public && <Icon name="lock" className="qt-character-card-progression-lock w-3 h-3 shrink-0" />}
            <span>
              {!p.public && <span className="sr-only">Private: </span>}
              {p.name}
            </span>
          </span>
          {!d.openEnded && (
            <span
              className="qt-progress qt-progress-sm"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-label={p.name}
            >
              <span className="qt-progress-fill" style={{ width: `${percent}%` }} />
            </span>
          )}
          <span className="qt-text-xs qt-text-secondary">{renderProgressionCardLine(p, d)}</span>
        </span>
      </Tooltip>
    </li>
  )
}

interface CharacterCardProps {
  character: HomepageCharacter
  /** Which edge of the portrait the card lines up with, so it stays on the page. */
  align?: 'start' | 'end'
  /** Above or below the portrait: chosen so the card never covers the wall. */
  placement?: 'above' | 'below'
}

/** Whether focus arrived by keyboard; engines without `:focus-visible` count every focus. */
function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(':focus-visible')
  } catch {
    return true
  }
}

export function CharacterCard({ character, align = 'start', placement = 'below' }: CharacterCardProps) {
  const newChat = useNewChatModalOptional()
  const router = useRouter()
  const { shouldHideChat } = useQuickHide()
  const popoverId = useId()
  const [open, setOpen] = useState(false)
  // The clock is read once, when the card opens: never in render, and the card does not tick.
  const [nowMs, setNowMs] = useState(0)
  const [fit, setFit] = useState<CardFit>(NO_FIT)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)

  const openCard = useCallback(() => {
    setNowMs(Date.now())
    setFit(NO_FIT)
    setOpen(true)
  }, [])

  const clearHoverTimer = useCallback(() => {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current)
      hoverTimer.current = null
    }
  }, [])
  useEffect(() => clearHoverTimer, [clearHoverTimer])

  const startChat = () => {
    clearHoverTimer()
    setOpen(false)
    if (newChat) {
      newChat.open({ characterId: character.id, characterName: character.name })
    } else {
      router.push(`/salon/new?characterId=${encodeURIComponent(character.id)}`)
    }
  }

  const { getProfileProvider } = useConnectionProfiles()
  const profileInfo = character.defaultConnectionProfileId
    ? getProfileProvider(character.defaultConnectionProfileId)
    : null

  // Strip a leading provider prefix (e.g., "GROK/grok-4.20..." → "grok-4.20...")
  const profileDisplayName = (() => {
    const name = profileInfo?.name || profileInfo?.modelName || ''
    if (!name) return ''
    const provider = profileInfo?.provider || ''
    const prefixes = [`${provider}/`, `${provider.toLowerCase()}/`]
    for (const prefix of prefixes) {
      if (name.startsWith(prefix)) return name.slice(prefix.length)
    }
    return name
  })()

  // The latest chat is offered only when quick-hide would show that chat.
  const latestChat = character.latestChat && !shouldHideChat({
    characterTags: character.latestChat.characterTags,
    conciergeState: character.latestChat.conciergeState,
  })
    ? character.latestChat
    : null
  const latestHref = latestChat ? `/salon/${latestChat.id}` : null
  const profileHref = `/aurora/${character.id}`

  const groups = character.groups ?? []
  const shownGroups = groups.slice(0, MAX_GROUP_BADGES)
  const moreGroups = groups.slice(MAX_GROUP_BADGES)

  const underWay = open ? activeProgressions(character.progressions, nowMs) : []
  const shownProgressions = underWay.slice(0, MAX_PROGRESSION_ROWS)
  const moreProgressions = underWay.length - shownProgressions.length

  // Measured once per opening: shift the card back inside the viewport, and
  // flip it to the other side of the portrait when its own side has no room.
  // Being readable is worth more than the rule that it never covers the wall.
  useLayoutEffect(() => {
    if (!open) return
    const popover = popoverRef.current
    const wrapper = wrapperRef.current
    if (!popover || !wrapper) return
    const card = popover.getBoundingClientRect()
    const anchor = wrapper.getBoundingClientRect()
    // Nothing laid out (a hidden tab, a test's DOM): nothing to measure.
    if (card.width === 0 && card.height === 0) return
    const visible = visibleBounds(wrapper)
    const margin = VIEWPORT_MARGIN_PX

    let nudge = 0
    if (card.right > visible.right - margin) nudge = visible.right - margin - card.right
    if (card.left + nudge < visible.left + margin) nudge = visible.left + margin - card.left

    // Room on each side of the portrait; negative is how far the card would overrun.
    const roomAbove = anchor.top - card.height - (visible.top + margin)
    const roomBelow = visible.bottom - margin - (anchor.bottom + card.height)
    let side: 'above' | 'below' = placement
    if (side === 'above' && roomAbove < 0 && (roomBelow >= 0 || roomBelow > roomAbove)) side = 'below'
    else if (side === 'below' && roomBelow < 0 && (roomAbove >= 0 || roomAbove > roomBelow)) side = 'above'
    // Neither side has room: slide the card over the portrait until its far edge shows.
    let nudgeY = 0
    if (side === 'above' && roomAbove < 0) nudgeY = -roomAbove
    if (side === 'below' && roomBelow < 0) nudgeY = roomBelow

    const flipped = side === placement ? null : side
    if (nudge !== 0 || nudgeY !== 0 || flipped) {
      setFit({ nudge: Math.round(nudge), nudgeY: Math.round(nudgeY), placement: flipped })
    }
  }, [open, placement])

  const handleMouseEnter = () => {
    clearHoverTimer()
    hoverTimer.current = setTimeout(openCard, HOVER_OPEN_DELAY_MS)
  }
  const handleMouseLeave = () => {
    clearHoverTimer()
    setOpen(false)
  }
  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && open) {
      event.stopPropagation()
      clearHoverTimer()
      setOpen(false)
    }
  }

  return (
    <div
      ref={wrapperRef}
      className="qt-character-card"
      data-favorite={character.isFavorite ? 'true' : undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={(event) => {
        // A click focuses the button too, and so does a dialog handing focus
        // back; neither is a request for the card.
        if (!open && isKeyboardFocus(event.target)) openCard()
      }}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        onClick={startChat}
        className="qt-character-card-button"
        aria-label={`Start a chat with ${character.name}`}
        aria-describedby={open ? popoverId : undefined}
      >
        <span className="qt-character-card-portrait">
          <Avatar
            name={character.name}
            src={character}
            size="lg"
          />
          {character.isFavorite && (
            <span className="qt-character-card-favorite" title="Favorite">
              <Icon name="star" className="w-3 h-3" />
            </span>
          )}
        </span>
        <span className="qt-character-card-name">{character.name}</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          id={popoverId}
          className="qt-character-card-popover"
          data-align={align}
          data-placement={fit.placement ?? placement}
          style={
            fit.nudge || fit.nudgeY
              ? ({
                  '--qt-character-card-nudge': `${fit.nudge}px`,
                  '--qt-character-card-nudge-y': `${fit.nudgeY}px`,
                } as CSSProperties)
              : undefined
          }
        >
          <p className="qt-card-title">{character.name}</p>
          {character.title && (
            <p className="qt-card-subtitle italic">{character.title}</p>
          )}
          {profileInfo && (
            <ProviderModelBadge
              provider={profileInfo.provider}
              modelName={profileDisplayName}
              tooltip={
                <span className="qt-tooltip-body">
                  <span className="qt-tooltip-title block">{profileInfo.name || profileInfo.modelName}</span>
                  <span className="block">
                    {profileInfo.provider} &middot; {profileInfo.modelName}
                  </span>
                </span>
              }
              size="sm"
              wrap
            />
          )}
          {groups.length > 0 && (
            <div className="qt-character-card-groups">
              {shownGroups.map((group) => (
                <GroupMembershipBadge key={group.id} group={group} href={`/aurora/groups/${group.id}`} />
              ))}
              {moreGroups.length > 0 && (
                <Tooltip
                  content={
                    <span className="qt-tooltip-body">
                      {moreGroups.map((group) => (
                        <span key={group.id} className="block">{group.name}</span>
                      ))}
                    </span>
                  }
                >
                  <Link
                    href={characterPageHref(character.id)}
                    className="qt-group-badge"
                    data-overflow="true"
                    aria-label={`${moreGroups.length} more ${moreGroups.length === 1 ? 'group' : 'groups'}: ${moreGroups.map((g) => g.name).join(', ')}`}
                  >
                    <span className="qt-group-badge-name">+{moreGroups.length}</span>
                  </Link>
                </Tooltip>
              )}
            </div>
          )}
          {shownProgressions.length > 0 && (
            <div className="qt-character-card-progressions">
              <p className="qt-character-card-progressions-label">Under way</p>
              <ul>
                {shownProgressions.map((entry) => (
                  <ProgressionRow key={entry.id} entry={entry} characterName={character.name} />
                ))}
              </ul>
              {moreProgressions > 0 && (
                <Link
                  href={characterPageHref(character.id, { section: 'details', anchor: 'progressions' })}
                  className="qt-character-card-progressions-more"
                >
                  and {moreProgressions} more under way
                </Link>
              )}
            </div>
          )}
          <div className="qt-character-card-links">
            {latestChat && latestHref && (
              <Link
                href={latestHref}
                className="qt-character-card-link"
              >
                <Icon name="play" className="w-3.5 h-3.5 shrink-0" />
                <span className="min-w-0">
                  Resume <span className="italic">{latestChat.title}</span>
                </span>
              </Link>
            )}
            <Link
              href={profileHref}
              className="qt-character-card-link"
            >
              <Icon name="profile" className="w-3.5 h-3.5 shrink-0" />
              <span>Open {character.name}&rsquo;s page</span>
            </Link>
          </div>
        </div>
      )}
    </div>
  )
}
