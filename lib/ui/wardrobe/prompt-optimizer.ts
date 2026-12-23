/**
 * The portrait-cue wizard, the browser's half: what the review answers with,
 * and the words for its scope and its recommendations. Pure; shared by both
 * UIs.
 *
 * @module lib/ui/wardrobe/prompt-optimizer
 */

import type { PromptRecommendation, PromptRecommendationKind } from '@/lib/wardrobe/prompt-optimizer.types'
import { GENERAL_WARDROBE_NAME, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'

export interface OptimizeResponse {
  examined: number
  recommendations: PromptRecommendation[]
  failedItemIds: string[]
  provider: string
  model: string
}

export interface DraftRecommendation extends PromptRecommendation {
  /** The cue to write — the proposal, as the operator may have edited it. */
  draft: string
  chosen: boolean
}

export const KIND_LABEL: Record<PromptRecommendationKind, string> = {
  fill: 'Blank — filled in',
  revise: 'Revised to match',
  shorten: 'Trimmed to fit',
}

/** "Whose wardrobe" and "what is left out", phrased for the tier under review. */
export function describeScope(container: WardrobeContainer, ownerName?: string): { whose: string; excluded: string } {
  switch (container.scope) {
    case 'character':
      return {
        whose: ownerName ? `${ownerName}'s` : "this character's",
        excluded: "Only the character's own pieces are examined: nothing shared from a group, project or Quilltap General",
      }
    case 'group':
      return {
        whose: ownerName ? `the ${ownerName} group's` : "this group's",
        excluded: "Only the group's own pieces are examined: nothing from a member's own closet, a project or Quilltap General",
      }
    case 'project':
      return {
        whose: ownerName ? `the ${ownerName} project's` : "this project's",
        excluded: "Only the project's own pieces are examined: nothing from a character's own closet, a group or Quilltap General",
      }
    case 'general':
      return {
        whose: `the ${GENERAL_WARDROBE_NAME}`,
        excluded: `Only the ${GENERAL_WARDROBE_NAME} pieces are examined: nothing from a character's own closet, a group or a project`,
      }
  }
}
