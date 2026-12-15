/**
 * The close drafter: the prompt for one slice of a stretch, and the parser.
 *
 * Unlike the sweep, it sees everything — whispers and the Host's arrivals and
 * departures included — each line marked with who heard it. The operator is
 * all-seeing, and so is this draft. It splits an item where the audience
 * changes, so each item says only what its audience saw, and never tells an
 * item's witnesses what happened out of their hearing.
 *
 * The witnesses of an item are worked out by code from its range, never by
 * the model. Suggested scopes are hints: every item arrives set to witnesses
 * only, General is never offered as a suggestion, and nothing drawn from a
 * whisper is suggested wider.
 *
 * Pure: the service supplies the lines, the names and the scopes on offer.
 *
 * @module scene-close/draft
 */

import type { LLMMessage } from '@/lib/llm/base'
import { parseLLMJson } from '@/lib/llm/llm-json'
import { renderClockStamp, type ExtractionClock } from '@/lib/memory/extraction/prompts/shared'
import { truncateText } from '@/lib/utils/truncate-text'
import { STRETCH_MESSAGE_CHAR_CAP } from '@/lib/memory/extraction/window'
import { assertDraftAnswered } from '@/lib/history/draft'

/** One numbered line of a slice, as the drafter is shown it. */
export interface CloseLine {
  /** 1-based within the slice. */
  n: number
  messageId: string
  createdAt: string | null
  /** The speaker's name, or null for a Host row or an established fact. */
  speaker: string | null
  text: string
  /** Names of who heard it. */
  heardBy: string[]
  /** Everyone present heard it (not a whisper). */
  public: boolean
  kind: 'spoken' | 'presence' | 'established-fact'
}

/** A scope the drafter may suggest, by the label it is shown. */
export interface CloseScopeOffer {
  label: string
  key: string
}

/** One drafted item, before the operator sees it. */
export interface CloseDraftItem {
  lead: string
  text: string
  timePhrase: string | null
  firstMessageId: string
  lastMessageId: string
  /** Scope keys the drafter suggests (hints only). */
  suggestedScopes: string[]
  /** A world change's bare fact, suggested. */
  worldChange: string | null
}

export interface CloseDraft {
  title: string
  items: CloseDraftItem[]
}

/** Numbered lines per drafting call. */
export const CLOSE_SLICE_LINES = 80

/** A slice that got no answer is halved until it is this small. */
export const CLOSE_MIN_SLICE_LINES = 20

const CLOSE_DRAFT_SYSTEM = `You keep the record of a story. A stretch of one conversation has just been closed, and you draft the account of it for the record. You see everything: every line, including whispers, and when people arrived and left. Each line says who heard it.

Write in the third person and the past tense, plainly, as a neutral record-keeper.

Return a TITLE for the stretch (3–8 words) drawn ONLY from what everyone present heard — never from a whisper or anything only some heard — and a list of ITEMS: the things that happened that are worth remembering.

Rules for items:
- Every item has one audience. Where the audience changes — someone arrives or leaves, or a whisper begins or ends — start a new item.
- An item says only what its audience saw or heard. Never tell an item's audience about something said or done out of their hearing.
- first_line and last_line give the numbers of the lines the item is drawn from.

For each item:
  lead          3–10 words naming what happened
  text          1–4 sentences, third person, past tense, naming the people involved
  when          optional: a short phrase for when it happened
  first_line    the number of the first line it is drawn from
  last_line     the number of the last line it is drawn from
  scopes        optional: labels from SCOPES ON OFFER where this item plainly matters to everyone in that scope (most items: none)
  world_change  optional: when the item leaves something true in the world whether or not a given person knows how it came about, the bare fact in one present-tense sentence

Return a JSON object only, no prose and no code fences: {"title": "...", "items": [...]}. An empty items list is a correct answer when nothing in the stretch is worth recording.`

/** Render one slice's numbered lines. */
export function renderCloseLines(lines: readonly CloseLine[]): string {
  return lines.map(line => {
    const stamp = line.createdAt ? `[${line.createdAt.slice(0, 16).replace('T', ' ')}] ` : ''
    const text = truncateText(line.text, STRETCH_MESSAGE_CHAR_CAP)
    if (line.kind === 'presence') return `L${line.n} ${stamp}— ${text}`
    if (line.kind === 'established-fact') return `L${line.n} ${stamp}ESTABLISHED FACT: ${text}`
    const audience = line.public
      ? `heard by everyone present: ${line.heardBy.join(', ') || 'no one'}`
      : `WHISPER, heard only by: ${line.heardBy.join(', ')}`
    return `L${line.n} ${stamp}${line.speaker ?? 'Someone'} (${audience}): ${text}`
  }).join('\n\n')
}

export function buildCloseDraftMessages(input: {
  chatTitle: string
  lines: readonly CloseLine[]
  scopes: readonly CloseScopeOffer[]
  clock: ExtractionClock
  sliceNote?: string
}): LLMMessage[] {
  const scopes = input.scopes.length > 0 ? input.scopes.map(s => `- ${s.label}`).join('\n') : '(none)'
  const user = [
    `CLOCK: current date/time ${renderClockStamp(input.clock)}; timeline mode ${input.clock.timelineMode}`,
    `CONVERSATION: ${input.chatTitle}`,
    `SCOPES ON OFFER:\n${scopes}`,
    input.sliceNote ?? '',
    `LINES:\n\n${renderCloseLines(input.lines)}`,
  ].filter(Boolean).join('\n\n')
  return [
    { role: 'system', content: CLOSE_DRAFT_SYSTEM },
    { role: 'user', content: user },
  ]
}

function str(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const t = value.replace(/\s+/g, ' ').trim()
  return truncateText(t, max, { trimEnd: true })
}

function lineNo(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value
  if (typeof value === 'string') {
    const m = value.match(/\d+/)
    if (m) return Number(m[0])
  }
  return null
}

/**
 * Read the drafter's answer for one slice. A range the parser cannot match
 * becomes the whole slice. Suggested scopes are kept only when on offer, and
 * dropped for an item drawn from any whispered line.
 */
export function parseCloseDraft(
  raw: string,
  lines: readonly CloseLine[],
  scopes: readonly CloseScopeOffer[],
): CloseDraft {
  assertDraftAnswered(raw)
  const parsed = parseLLMJson<unknown>(raw)
  const obj = (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed as Record<string, unknown> : {}
  const list = Array.isArray(parsed) ? parsed : Array.isArray(obj.items) ? obj.items : []
  const byNumber = new Map(lines.map(l => [l.n, l]))
  const first = lines[0]
  const last = lines[lines.length - 1]
  const byLabel = new Map(scopes.map(s => [s.label.toLowerCase(), s.key]))

  const items: CloseDraftItem[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const lead = str(item.lead, 120).replace(/^\*+|\*+$/g, '').replace(/[.:]+$/, '')
    const text = str(item.text, 1500)
    if (!lead || !text || !first || !last) continue
    let a = lineNo(item.first_line ?? item.firstLine)
    let b = lineNo(item.last_line ?? item.lastLine)
    if (a === null || b === null || !byNumber.has(a) || !byNumber.has(b)) {
      a = first.n
      b = last.n
    }
    if (a > b) [a, b] = [b, a]
    const inRange = lines.filter(l => l.n >= a! && l.n <= b!)
    const whispered = inRange.some(l => l.kind === 'spoken' && !l.public)
    const rawScopes = Array.isArray(item.scopes) ? item.scopes : []
    const suggestedScopes = whispered
      ? []
      : [...new Set(rawScopes.map(s => (typeof s === 'string' ? byLabel.get(s.trim().toLowerCase()) : undefined)).filter((k): k is string => !!k && k !== 'general'))]
    items.push({
      lead,
      text,
      timePhrase: str(item.when, 80) || null,
      firstMessageId: byNumber.get(a)!.messageId,
      lastMessageId: byNumber.get(b)!.messageId,
      suggestedScopes,
      worldChange: str(item.world_change ?? item.worldChange, 400) || null,
    })
  }
  return { title: str(obj.title, 120), items }
}
