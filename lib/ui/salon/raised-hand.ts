/**
 * What the raised hand's chip says. Client-only and pure.
 *
 * @module lib/ui/salon/raised-hand
 */

import type { RaisedHandStatus } from './stream-helpers'

/** The chip's line, and whether its × lowers the hand or dismisses a note. */
export function describeRaisedHand(status: RaisedHandStatus): { label: string; lowers: boolean } {
  switch (status.kind) {
    case 'raised':
      return { label: 'Hand raised — the next speaker will be asked to yield', lowers: true }
    case 'asked':
      return { label: `${status.characterName} is weighing your raised hand…`, lowers: false }
    case 'yielded':
      return { label: `${status.characterName} yields the floor — it is yours`, lowers: false }
    case 'declined':
      return { label: `${status.characterName} carried on regardless; your hand is lowered`, lowers: false }
    case 'unasked':
      return { label: 'The room fell quiet before anyone was asked — the floor is yours', lowers: false }
  }
}
