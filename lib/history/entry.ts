/**
 * History entries: how one run's (or one close's) items become documents.
 *
 * An entry is `Knowledge/History/<date>.md`, named by the real day of the
 * newest message read, with a numeric suffix when the name is taken. Its
 * frontmatter carries `kind: history-entry`, the origin, when it was filed,
 * the real days the messages span and the source conversations by id and
 * title. The body opens with a heading naming the day (or span of days) and
 * the conversations, then lists the items as bullets with a bold lead, in the
 * order of the chats' messages.
 *
 * An entry that would be longer than Knowledge recall sends whole is split by
 * chat into several files, so each arrives complete.
 *
 * Pure: the caller resolves dates on the memory calendar and checks which
 * names are taken.
 *
 * @module history/entry
 */

import { serializeFrontmatter } from '@/lib/doc-edit/markdown-parser'
import { estimateTokens } from '@/lib/tokens/token-counter'
import { DEFAULT_INLINE_TOKEN_THRESHOLD } from '@/lib/chat/context/knowledge-injector'
import type { HistoryFilingOrigin } from '@/lib/schemas/history.types'

/** The history's folder in its owner's store. */
export const HISTORY_FOLDER = 'Knowledge/History'

/** The rubric: what counts as significant for this history. */
export const HISTORY_RUBRIC_PATH = `${HISTORY_FOLDER}/instructions.md`

/** The standing facts: what is true now in this history's scope. */
export const HISTORY_STANDING_PATH = `${HISTORY_FOLDER}/standing.md`

/**
 * An entry stays under this many tokens so recall sends it whole. A little
 * under the recall threshold, because the injector measures the body and its
 * own framing.
 */
export const HISTORY_ENTRY_TOKEN_BUDGET = Math.floor(DEFAULT_INLINE_TOKEN_THRESHOLD * 0.9)

/** One item, ready to be written. */
export interface EntryItem {
  lead: string
  text: string
  timePhrase?: string | null
}

/** One conversation's part of an entry. */
export interface EntryChatPart {
  chatId: string
  chatTitle: string
  /** Real days (YYYY-MM-DD, memory calendar) of the first and last message read. */
  fromDay: string
  toDay: string
  items: EntryItem[]
}

/** What one entry file holds. */
export interface EntryDocument {
  /** The day the file is named by: the newest message read. */
  day: string
  content: string
  parts: EntryChatPart[]
  leads: string[]
  itemCount: number
}

/** Extra frontmatter for an entry a close wrote. */
export interface EntryCloseFacts {
  sceneCloseId: string
  title: string
  /** The date by the chat's Story's Clock, when it has one. */
  storyDate?: string | null
}

function daySpan(fromDay: string, toDay: string): string {
  return fromDay === toDay ? fromDay : `${fromDay} – ${toDay}`
}

function renderItem(item: EntryItem): string {
  const when = item.timePhrase ? ` (${item.timePhrase})` : ''
  return `- **${item.lead}**${when}. ${item.text}`
}

/** Render one entry file over `parts` (all non-empty). */
export function renderEntryDocument(input: {
  parts: EntryChatPart[]
  origin: HistoryFilingOrigin
  filedAt: string
  close?: EntryCloseFacts | null
}): EntryDocument {
  const parts = input.parts.filter(p => p.items.length > 0)
  const fromDay = parts.map(p => p.fromDay).sort()[0] ?? ''
  const toDay = parts.map(p => p.toDay).sort().reverse()[0] ?? fromDay
  const titles = parts.map(p => p.chatTitle || 'Untitled conversation')

  const frontmatter: Record<string, unknown> = {
    kind: 'history-entry',
    origin: input.origin,
    filedAt: input.filedAt,
    from: fromDay,
    to: toDay,
    sources: parts.map(p => ({ id: p.chatId, title: p.chatTitle })),
  }
  if (input.close) {
    frontmatter.sceneCloseId = input.close.sceneCloseId
    frontmatter.title = input.close.title
    if (input.close.storyDate) frontmatter.storyDate = input.close.storyDate
  }

  const heading = input.close?.title
    ? `# ${daySpan(fromDay, toDay)}: ${input.close.title}`
    : `# ${daySpan(fromDay, toDay)}: ${titles.join('; ')}`
  const lines: string[] = [heading, '']
  if (input.close?.storyDate) lines.push(`_Story date: ${input.close.storyDate}_`, '')
  if (input.close && titles.length > 0) lines.push(`_From ${titles.join('; ')}_`, '')
  for (const part of parts) {
    for (const item of part.items) lines.push(renderItem(item))
  }
  const body = `${lines.join('\n').trimEnd()}\n`
  const leads = parts.flatMap(p => p.items.map(i => i.lead))
  return {
    day: toDay,
    content: `${serializeFrontmatter(frontmatter)}\n${body}`,
    parts,
    leads,
    itemCount: leads.length,
  }
}

/**
 * Render a run's entry, split by chat into several files when one file would
 * be too long for recall to send whole. A single chat whose items alone run
 * over is split by items, so no file is larger than it must be.
 */
export function renderEntryDocuments(input: {
  parts: EntryChatPart[]
  origin: HistoryFilingOrigin
  filedAt: string
  close?: EntryCloseFacts | null
  tokenBudget?: number
}): EntryDocument[] {
  const budget = input.tokenBudget ?? HISTORY_ENTRY_TOKEN_BUDGET
  const parts = input.parts.filter(p => p.items.length > 0)
  if (parts.length === 0) return []
  const fits = (ps: EntryChatPart[]) =>
    estimateTokens(renderEntryDocument({ ...input, parts: ps }).content) <= budget

  if (fits(parts)) return [renderEntryDocument({ ...input, parts })]

  const docs: EntryDocument[] = []
  for (const part of parts) {
    if (fits([part])) {
      docs.push(renderEntryDocument({ ...input, parts: [part] }))
      continue
    }
    let current: EntryItem[] = []
    for (const item of part.items) {
      const next = [...current, item]
      if (current.length > 0 && !fits([{ ...part, items: next }])) {
        docs.push(renderEntryDocument({ ...input, parts: [{ ...part, items: current }] }))
        current = [item]
      } else {
        current = next
      }
    }
    if (current.length > 0) docs.push(renderEntryDocument({ ...input, parts: [{ ...part, items: current }] }))
  }
  return docs
}

/**
 * The first free file name for an entry of `day`: `<day>.md`, then
 * `<day>-2.md`, `<day>-3.md`… `isTaken` answers for a path in the folder
 * (case folded the way the store folds it; the caller decides).
 */
export function chooseEntryPath(day: string, isTaken: (path: string) => boolean): string {
  const base = `${HISTORY_FOLDER}/${day}`
  if (!isTaken(`${base}.md`)) return `${base}.md`
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base}-${n}.md`
    if (!isTaken(candidate)) return candidate
  }
  return `${base}-${Date.now()}.md`
}

/** The rubric written when a history is started. The operator rewrites it. */
export function defaultRubricDocument(ownerLabel: string): string {
  return `${serializeFrontmatter({ kind: 'history-rubric', embed: false, character_write: false })}
# What counts as significant for ${ownerLabel}

The daily sweep reads the conversations this history draws on and records only what this note calls significant. Write it in plain language; the sweep follows it.

- Events that change the course of a story: arrivals and departures, decisions with consequences, discoveries, deaths, births, betrothals, quarrels that end a friendship.
- Changes to the world that last: places built or destroyed, titles and property changing hands, rules and laws made or broken.
- Leave out small talk, routine days and anything that only matters within one scene.
`
}

/** The standing-facts file as it is first written: empty but for its frontmatter. */
export function blankStandingDocument(ownerLabel: string): string {
  return `${serializeFrontmatter({ kind: 'history-standing', embed: false })}
# Standing facts: ${ownerLabel}
`
}
