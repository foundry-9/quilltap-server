/**
 * What the Storyteller's board shows of a round, shared by both UIs (5.0
 * port): the cards' order, classes and words, and a bid folded into the round
 * as it arrives.
 *
 * @module lib/ui/salon/storyteller-board
 */

import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'

export interface StorytellerRoundResponse {
  round: StorytellerRound | null
}

export const TIER_BADGE: Record<string, string> = {
  simple: 'qt-badge-secondary',
  lookup: 'qt-badge-info',
  act: 'qt-badge-warning',
  destroy: 'qt-badge-destructive',
}

export function cardClass(bid: StorytellerBid, selected: boolean, draggable: boolean, dragging: boolean): string {
  const classes = ['qt-storyteller-card']
  if (selected) classes.push('qt-storyteller-card-selected')
  if (draggable) classes.push('qt-storyteller-card-draggable')
  if (dragging) classes.push('qt-storyteller-card-dragging')
  if (bid.status === 'bid' && bid.tier === 'act') classes.push('qt-storyteller-card-act')
  if (bid.status === 'bid' && bid.tier === 'destroy') classes.push('qt-storyteller-card-destroy')
  if (bid.status !== 'bid' && bid.status !== 'pending') classes.push('qt-storyteller-card-quiet')
  return classes.join(' ')
}

export function statusLine(bid: StorytellerBid): string | null {
  switch (bid.status) {
    case 'pending':
      return 'Considering…'
    case 'pass':
      return bid.plan ? `Passes: ${bid.plan}` : `Passes${bid.reason ? ` — ${bid.reason}` : ''}`
    case 'error':
      return `No bid — ${bid.reason ?? 'the call failed'}`
    case 'kept-quiet':
      return 'Kept quiet this round'
    default:
      return null
  }
}

/**
 * The board's card order: the operator's arrangement where there is one, with
 * any card it does not name (a late bid) following in the round's own order.
 */
export function arrangeBids(bids: StorytellerBid[], arrangement: string[] | null): StorytellerBid[] {
  if (!arrangement) return bids
  const byId = new Map(bids.map((b) => [b.participantId, b]))
  const placed = arrangement.flatMap((id) => {
    const bid = byId.get(id)
    return bid ? [bid] : []
  })
  const named = new Set(arrangement)
  return [...placed, ...bids.filter((b) => !named.has(b.participantId))]
}

export function ordinal(n: number): string {
  const words = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth']
  return words[n - 1] ?? `#${n}`
}

/** Patch one card into a cached round (the stream's `storytellerBid` frames). */
export function withBid(round: StorytellerRound, bid: StorytellerBid): StorytellerRound {
  const bids = round.bids.some((b) => b.participantId === bid.participantId)
    ? round.bids.map((b) => (b.participantId === bid.participantId ? bid : b))
    : [...round.bids, bid]
  return { ...round, bids }
}
