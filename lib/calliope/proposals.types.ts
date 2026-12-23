/**
 * A proposal of Calliope's as the author is shown it, as types only
 * (`./proposals.ts` builds it; the editor reads it).
 *
 * @module lib/calliope/proposals.types
 */

import type { ChangeSet } from '@/lib/themes/assist/change-set'
import type { ProposalReview } from '@/lib/themes/assist/review.types'

/** What the author has decided; absent while it is offered. */
export type ProposalDecision = 'kept' | 'discarded'

export type ProposalState = 'offered' | 'kept' | 'discarded' | 'stale'

/** A stored proposal as the author is shown it, judged against the draft as it now is. */
export interface ProposalView {
  id: string
  createdAt: string
  title: string
  reason: string
  state: ProposalState
  /** The draft has changed since she made it (it may still apply). */
  draftChanged: boolean
  /** What it does now; null when it is stale. */
  review: ProposalReview | null
  /** Why it no longer applies (stale only). */
  staleReason: string | null
  operations: ChangeSet['operations']
}
