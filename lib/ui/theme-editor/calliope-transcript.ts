/**
 * Calliope's transcript, as the author reads it: what each of her tools is
 * called, which stored rows are tools, a message's attachments, and what is
 * asked of her when a proposal has gone stale. Shared by the React and
 * Angular apps.
 *
 * @module lib/ui/theme-editor/calliope-transcript
 */

import type { ConsoleAttachmentView } from '@/lib/console-engine/attachment-view.types'
import { parseJsonOr } from '@/lib/utils/safe-json'
import type { CalliopeMessage, ProposalView } from './calliope-client'

/** What each of her tools is called in the transcript. */
export const TOOL_LINES: Record<string, string> = {
  theme_read_draft: 'Read the draft',
  theme_lookup_tokens: 'Looked up tokens',
  theme_lookup_hooks: 'Looked up hooks',
  theme_check_contrast: 'Measured a contrast',
  theme_propose: 'Set down a proposal',
}

export interface ToolRow {
  toolName: string
  success: boolean
}

/** The tool a stored TOOL message records, or null when the message is not one. */
export function toolRowOf(message: CalliopeMessage): ToolRow | null {
  if (message.role !== 'TOOL' || !message.content) return null
  const parsed = parseJsonOr<{ toolName?: unknown; success?: unknown } | null>(message.content, null)
  return typeof parsed?.toolName === 'string' ? { toolName: parsed.toolName, success: parsed.success === true } : null
}

/** The quiet line for a tool she used; empty for one the transcript does not mention. */
export function toolLine(row: ToolRow): string {
  if (row.toolName === 'theme_propose' && !row.success) return 'A proposal did not pass her checks; she mended it'
  if (row.toolName === 'submit_final_response') return ''
  return TOOL_LINES[row.toolName] ?? row.toolName
}

/** A message's attachments, as the route resolved them. */
export function attachmentViews(m: CalliopeMessage): ConsoleAttachmentView[] {
  return (m.attachments ?? []).filter((a): a is ConsoleAttachmentView => typeof a === 'object' && a !== null)
}

/** What goes in the composer when a stale proposal is asked for again. */
export function askAgainText(p: ProposalView): string {
  return `Your proposal "${p.title}" no longer applies to the draft as it is now (${p.staleReason ?? 'it has changed'}). Please read the draft again and propose it afresh.`
}
