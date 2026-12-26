/**
 * The Host's Scenario Builder: his picture, his words for a run, how a run's
 * answer is read, and the name a scene is offered under.
 *
 * Client-safe.
 *
 * @module lib/ui/scenario/scenario-builder
 */

import { STAFF_AVATARS } from '@/lib/chat/staff-display-names'
import type { AgentResultFrame } from '@/lib/chat/stream-frame-schema'
import type { AgentStreamToolCall } from '@/lib/chat/tool-call-fold'
import { truncateText } from '@/lib/utils/truncate-text'

export const HOST_AVATAR = STAFF_AVATARS.host ?? '/images/avatars/host-avatar.webp'

/** The scene an `agentResult` frame carries, or null when it carries none. */
export const readScene = (frame: AgentResultFrame): string | null =>
  typeof frame.result.scenario === 'string' ? frame.result.scenario : null

export const SCENARIO_BUILDER_MESSAGES = {
  cannotBegin: (status: number) => `The Host could not begin (HTTP ${status}).`,
  noBody: 'The Host could not begin: no response arrived.',
  wentQuiet: 'The Host went quiet before the scene was finished. Do try again.',
  failed: 'The Host could not complete the enquiry.',
  /** The review pane has no way to run afresh, so this does not offer one (#1112). */
  mayBeCutShort:
    'The wire fell silent without a full stop, so this scene may be missing its ending. It is kept as it arrived; if it breaks off, finish it by hand or have it revised.',
}

/** The name the Save dialog opens with. */
export function defaultSceneName(location: string, time: string): string {
  return (
    truncateText([location.trim(), time.trim()].filter(Boolean).join(' — '), 100, { ellipsis: '' }) ||
    'A scene set by the Host'
  )
}

/** One line of the Host's activity, by tool — the argument shown is the most telling one. */
export function describeHostActivity(call: Pick<AgentStreamToolCall, 'name' | 'arguments'>): string {
  const args = call.arguments ?? {}
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string) : '')
  // Queries go inside the Host's own quotation marks; strip any the model added.
  const quoted = (key: string) => `“${str(key).trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')}”`
  switch (call.name) {
    case 'search_web':
      return `Consulting the wider world about ${quoted('query')}`
    case 'curl':
      return `Reading ${str('url') || 'a page from the wider world'}`
    case 'search':
      return `Leafing through the stores for ${quoted('query')}`
    case 'find_documents':
      return str('text')
        ? `Asking after documents about ${quoted('text')}`
        : str('name')
          ? `Asking after a document named ${quoted('name')}`
          : 'Asking after the documents on hand'
    case 'list_documents':
      return `Surveying the shelves${str('folder') ? ` of ${str('folder')}` : str('store') ? ` of ${str('store')}` : ''}`
    case 'doc_read_file':
      return `Opening ${str('path') || str('uri') || 'a document'}`
    case 'doc_grep':
      return `Hunting through the papers for ${quoted('query')}`
    case 'doc_list_files':
      return `Surveying the shelves${str('folder') ? ` of ${str('folder')}` : ''}`
    case 'doc_read_frontmatter':
    case 'doc_read_heading':
      return `Consulting ${str('path') || str('uri') || 'a document'}`
    case 'submit_final_response':
      return 'Setting the scene down on paper'
    default:
      return `Busying himself with ${call.name}`
  }
}
