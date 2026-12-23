/**
 * Import from Instructions, the browser's half: where the run is asked for,
 * how its result is read, and the words for what Aurora is doing and what is
 * out of her reach. Pure; shared by the React wizard and the Angular one.
 *
 * @module lib/ui/wardrobe/instruction-design
 */

import type { AgentResultFrame } from '@/lib/chat/stream-frame-schema'
import type { AgentStreamToolCall } from '@/lib/chat/tool-call-fold'
import { profileCanSearchWeb } from '@/lib/llm/profile-web-reach'
import type { WardrobeDesignResult } from '@/lib/wardrobe/instruction-design/request-schema'
import type { WardrobeProposalInput } from '@/lib/wardrobe/proposal/types'
import { GENERAL_CONTAINER, wardrobeCollectionActionUrl } from '@/lib/wardrobe/wardrobe-container'
import {
  summarizeReview,
  toOutfitDraft,
  toReviewItems,
  type OutfitDraft,
  type ReusedPiece,
  type ReviewItem,
} from './proposal-review'

export const DESIGN_URL = wardrobeCollectionActionUrl(GENERAL_CONTAINER, 'design-from-instructions')
export const DEFAULTS_URL = wardrobeCollectionActionUrl(GENERAL_CONTAINER, 'design-defaults')

export interface DesignDone {
  proposal: WardrobeDesignResult
  /** "provider • model", as the stream reported it. */
  designedBy: string
}

/** The design an `agentResult` frame carries, or null when it carries none that can be read. */
export const readDesign = (frame: AgentResultFrame): DesignDone | null => {
  const proposal = frame.result.proposal as WardrobeDesignResult | undefined
  if (!proposal || typeof proposal !== 'object' || !Array.isArray(proposal.items)) return null
  return {
    proposal: {
      items: proposal.items,
      outfit: proposal.outfit ?? null,
      reuse: Array.isArray(proposal.reuse) ? proposal.reuse : [],
      notes: typeof proposal.notes === 'string' ? proposal.notes : '',
    },
    designedBy: [frame.provider, frame.modelName].filter((part) => typeof part === 'string' && part).join(' • '),
  }
}

export const DESIGN_MESSAGES = {
  cannotBegin: (status: number) => `Aurora could not begin (HTTP ${status}).`,
  noBody: 'Aurora could not begin: no response arrived.',
  wentQuiet: 'Aurora went quiet before the design was finished. Do try again.',
  failed: 'Aurora could not finish the design.',
}

/** The host of a URL, or the text itself when it is not one — a fetch row never shows a whole address. */
function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** One line of Aurora's activity, by tool — the argument shown is the most telling one. */
export function describeAuroraActivity(call: Pick<AgentStreamToolCall, 'name' | 'arguments'>): string {
  const args = call.arguments ?? {}
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '')
  const quoted = (key: string) => `“${str(key).replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')}”`
  switch (call.name) {
    case 'search_web':
      return `Enquiring abroad about ${quoted('query')}`
    case 'curl':
      return `Reading ${str('url') ? hostOf(str('url')) : 'a page'}`
    case 'search':
      return `Leafing through the stores for ${quoted('query')}`
    case 'doc_read_file':
      return `Opening ${str('path') || str('uri') || 'a document'}`
    case 'doc_grep':
      return `Combing the papers for ${quoted('query')}`
    case 'doc_list_files':
      return `Surveying the shelves${str('folder') ? ` of ${str('folder')}` : ''}`
    case 'doc_read_frontmatter':
    case 'doc_read_heading':
      return `Consulting ${str('path') || str('uri') || 'a document'}`
    case 'lookup_character':
      return `Taking ${str('character') ? `${str('character')}’s` : 'someone’s'} measure`
    case 'lookup_memories':
      return 'Turning over the memories'
    case 'lookup_messages':
    case 'read_messages':
      return 'Recalling a conversation'
    case 'run_sql':
      return 'Consulting the ledgers'
    case 'submit_final_response':
      return 'Pinning the design'
    default:
      return `Working with ${call.name}`
  }
}

/** Why the web is wholly or partly out of reach, in the house voice; null when all of it is to hand. */
export function describeWebReach(reach: {
  searchConfigured: boolean
  profileAllowsSearch: boolean
  curlConfigured: boolean
  /** The profile searches the web natively, with no search provider. */
  profileSearchesNatively?: boolean
}): string | null {
  const canSearch = profileCanSearchWeb(
    { allowWebSearch: reach.profileAllowsSearch, useNativeWebSearch: reach.profileSearchesNatively },
    { webSearchConfigured: reach.searchConfigured },
  )
  if (canSearch && reach.curlConfigured) return null
  if (!canSearch && !reach.curlConfigured) {
    return reach.searchConfigured
      ? 'This model’s profile does not permit web search and no page-fetching is permitted, so the wider world is out of reach.'
      : 'No search provider is configured and no page-fetching is permitted, so the wider world is out of reach.'
  }
  if (canSearch) {
    return 'Aurora may search the web but not open the pages she finds: the curl plugin has no permitted addresses.'
  }
  return reach.searchConfigured
    ? 'Aurora may open pages but not search for them: this model’s profile does not permit web search.'
    : 'Aurora may open pages but not search for them: no search provider is configured.'
}

/** The review pane's state for one design. */
export interface DesignReview {
  items: ReviewItem[]
  outfit: OutfitDraft
  reused: ReusedPiece[]
  notes: string
  designedBy: string
}

/** A fresh design, everything on it selected. */
export function toDesignReview(done: DesignDone): DesignReview {
  const { proposal } = done
  return {
    items: toReviewItems(proposal.items),
    outfit: toOutfitDraft(proposal.outfit, proposal.items.length + proposal.reuse.length),
    reused: proposal.reuse.map((piece) => ({ ...piece, selected: true })),
    notes: proposal.notes,
    designedBy: done.designedBy,
  }
}

/** The proposal as it now stands on the review pane, for a revision. */
export function currentProposal(state: DesignReview): WardrobeProposalInput {
  const { willCreateOutfit } = summarizeReview(state.items, state.outfit, state.reused)
  return {
    items: state.items
      .filter((item) => item.selected)
      .map(({ title, description, imagePrompt, types, appropriateness }) => ({
        title,
        description,
        imagePrompt,
        types,
        appropriateness,
      })),
    outfit: willCreateOutfit
      ? {
          title: state.outfit.title,
          description: state.outfit.description,
          appropriateness: state.outfit.appropriateness,
        }
      : null,
    reuseItemIds: state.reused.filter((piece) => piece.selected).map((piece) => piece.id),
  }
}
