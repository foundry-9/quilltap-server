/**
 * The words of an agent run's log: who is at work, and one line per tool call.
 *
 * `describeAgentRunActivity` is the one table of plain log lines for the
 * research tools (the research kit, the document reads, the record lookups and
 * read-only SQL) and the handful of others a run may reach for. The agent-run
 * log uses it as it stands; Brahma's Atlas wizard uses it with its own closing
 * line. A persona with a voice of its own (the Host, Aurora) keeps its own
 * table.
 *
 * Pure and client-safe.
 *
 * @module lib/agent-runs/describe
 */

import { truncateText } from '@/lib/utils/truncate-text'
import type { AgentRunView } from './types'

/** The parts of a tool call a log line is written from. */
export interface DescribableToolCall {
  name: string
  arguments?: Record<string, unknown>
}

/** The longest an SQL statement runs in a log line. */
const SQL_SUMMARY_CHARS = 110

/**
 * A query as it sits inside our own double quotes: a wrapping pair is dropped,
 * and a phrase quoted within it (`"Zbinden Trust" Osage Duchy`) takes single
 * quotes, so the outer pair is never broken or doubled.
 */
export function quoteInner(text: string): string {
  const wrapped = /^["“']([^"“”']*)["”']$/.exec(text)
  const body = wrapped ? wrapped[1] : text
  return body
    .replace(/["“]([^"“”]*)["”]/g, '‘$1’')
    .replace(/["“”]/g, '')
    .trim()
}

/**
 * A document's address as a person would read it: a `qtap://` address loses
 * its percent-encoding (`Group%20Files%3A%20Crew` → `Group Files: Crew`). A
 * plain path, or an address that will not decode, is left as written.
 */
export function readableAddress(address: string): string {
  if (!address.startsWith('qtap://')) return address
  try {
    return decodeURIComponent(address)
  } catch {
    return address
  }
}

/** An SQL statement on one line, cut to a readable length; '' when there is none. */
export function summarizeSql(sql: string): string {
  const oneLine = sql.replace(/\s+/g, ' ').replace(/;\s*$/, '').trim()
  return truncateText(oneLine, SQL_SUMMARY_CHARS)
}

/**
 * One line for a tool call — the argument shown is the most telling one.
 * `finalLine` is what `submit_final_response` reads as (the surface's own
 * words for "writing it up").
 */
export function describeAgentRunActivity(
  call: DescribableToolCall,
  options: { finalLine?: string } = {},
): string {
  const args = call.arguments ?? {}
  const str = (key: string) => (typeof args[key] === 'string' ? (args[key] as string).trim() : '')
  const quoted = (key: string) => `“${quoteInner(str(key))}”`
  const about = (key: string, lead = 'for') => (str(key) ? ` ${lead} ${quoted(key)}` : '')
  const address = () => readableAddress(str('path') || str('uri')) || 'a document'

  switch (call.name) {
    // The stores.
    case 'search':
      return `Searching the stores for ${quoted('query')}`
    case 'find_documents':
      if (str('text')) return `Looking for documents about ${quoted('text')}`
      if (str('name')) return `Looking for a document named ${quoted('name')}`
      return `Looking through the documents${str('folder') ? ` in ${str('folder')}` : ''}`
    case 'list_documents':
      return `Surveying the shelves${str('folder') ? ` of ${str('folder')}` : str('store') ? ` of ${str('store')}` : ''}`
    case 'doc_read_file':
      return `Reading ${address()}`
    case 'doc_grep':
      return `Combing the papers for ${quoted('query')}`
    case 'doc_list_files':
      return `Surveying the shelves${str('folder') ? ` of ${str('folder')}` : ''}`
    case 'doc_read_frontmatter':
    case 'doc_read_heading':
      return `Consulting ${address()}`

    // The records.
    case 'lookup_character':
      return `Looking up ${str('character') || 'a character'}`
    case 'lookup_memories':
      return `Turning over the memories${about('query')}`
    case 'lookup_messages':
      return `Searching the conversations for ${quoted('query')}`
    case 'lookup_conversations':
      return `Going through the conversations${about('query')}`
    case 'read_messages':
      return 'Reading a conversation'
    case 'lookup_chat_state':
      return 'Taking stock of who is here and what they carry'
    case 'lookup_project':
      return `Looking up the project ${str('project') || 'in question'}`
    case 'lookup_group':
      return `Looking up the group ${str('group') || 'in question'}`
    case 'lookup_atlas':
      return `Consulting the Atlas${about('query')}`
    case 'lookup_wardrobe':
      return `Going through the wardrobe${about('query')}`
    case 'lookup_pictures':
      return str('picture') ? 'Looking into a picture' : `Leafing through the pictures${about('query')}`
    case 'run_sql': {
      const sql = summarizeSql(str('sql'))
      return sql ? `Consulting the ledgers: ${sql}` : 'Consulting the ledgers'
    }

    // The wider world, and the rest of a chat's slate.
    case 'search_web':
      return `Consulting the wider world about ${quoted('query')}`
    case 'curl':
      return `Reading ${str('url') || 'a page from the wider world'}`
    case 'generate_image':
      return 'Commissioning a picture'
    case 'run_custom':
      return `Running the custom tool ${str('tool') || str('name') || 'requested'}`

    case 'submit_final_response':
      return options.finalLine ?? 'Writing up the answer'
    default:
      return `Working with ${call.name}`
  }
}

/** Who is at work on a run, as the log's headline. */
export function agentRunLabel(run: Pick<AgentRunView, 'kind' | 'actor' | 'subject'>): string {
  switch (run.kind) {
    case 'carina':
      return `${run.actor} is looking into the matter…`
    case 'brahma':
      return 'Brahma is going through the records…'
    case 'custom-tool-research':
      return run.subject
        ? `Pascal is making enquiries for “${quoteInner(run.subject)}”…`
        : 'Pascal is making enquiries…'
  }
}

/** The accessible name of a run's list of tool calls. */
export function agentRunListLabel(run: Pick<AgentRunView, 'kind' | 'actor'>): string {
  switch (run.kind) {
    case 'carina':
      return `${run.actor}’s enquiries`
    case 'brahma':
      return 'Brahma’s searches'
    case 'custom-tool-research':
      return 'Pascal’s enquiries'
  }
}
