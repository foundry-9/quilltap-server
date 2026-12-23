/**
 * The lore wizard's reading of Brahma's answer and its words for a run.
 * Shared by the React and the Angular wizards. Client-safe: pure.
 *
 * @module lib/ui/atlas/lore-wizard
 */

import { describeAgentRunActivity, type DescribableToolCall } from '@/lib/agent-runs/describe'
import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema'
import type { AgentResultFrame } from '@/lib/chat/stream-frame-schema'

export const BRAHMA_AVATAR = '/images/avatars/brahma-avatar.webp'

export interface AtlasLoreResult {
  draft: AtlasLoreDraft
  /** False when the answer did not come back in proper order and was kept whole as knowledge. */
  structured: boolean
}

/** The draft an `agentResult` frame carries, or null when it carries none. */
export function readAtlasLoreResult({ result }: AgentResultFrame): AtlasLoreResult | null {
  const draft = result.draft as AtlasLoreDraft | undefined
  if (!draft || typeof draft !== 'object' || typeof draft.name !== 'string') return null
  return {
    draft: {
      name: draft.name,
      aliases: Array.isArray(draft.aliases) ? draft.aliases.filter((a): a is string => typeof a === 'string') : [],
      graphicPrompt: typeof draft.graphicPrompt === 'string' ? draft.graphicPrompt : null,
      knowledge: typeof draft.knowledge === 'string' ? draft.knowledge : null,
    },
    structured: result.structured !== false,
  }
}

export const ATLAS_LORE_MESSAGES = {
  cannotBegin: (status: number) => `Brahma could not begin (HTTP ${status}).`,
  noBody: 'Brahma could not begin: no response arrived.',
  wentQuiet: 'Brahma went quiet before the draft was finished. Do try again.',
  failed: 'Brahma could not finish the draft.',
}

/**
 * One line of Brahma's activity, by tool: the shared research table
 * (`lib/agent-runs/describe.ts`), closed in the wizard's own words.
 */
export function describeBrahmaActivity(call: DescribableToolCall): string {
  return describeAgentRunActivity(call, { finalLine: 'Inking the entry' })
}
