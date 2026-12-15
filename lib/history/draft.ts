/**
 * The history drafter: the prompt a sweep sends for one slice of one chat, and
 * the one parser that reads the answer.
 *
 * The drafter is a neutral record-keeper. It is handed the slice as the whole
 * room heard it, the history's rubric, the current standing facts and the
 * leads of the newest entries, and returns only what the rubric calls
 * significant — possibly nothing. An item may carry the bare fact of a
 * **world change**: something true whether or not a character knows how it
 * came about.
 *
 * Pure: no reads, no writes.
 *
 * @module history/draft
 */

import type { LLMMessage } from '@/lib/llm/base'
import { parseLLMJson } from '@/lib/llm/llm-json'
import { renderStretch, type StretchMessage } from '@/lib/memory/extraction/window'
import { renderClockStamp, type ExtractionClock } from '@/lib/memory/extraction/prompts/shared'
import { truncateText } from '@/lib/utils/truncate-text'

/** One drafted item. */
export interface HistoryDraftItem {
  /** A short bold lead: a few words naming what happened. */
  lead: string
  /** A few sentences, third person, past tense. */
  text: string
  /** An optional phrase for when it happened ("that evening", "the third night at sea"). */
  timePhrase: string | null
  /** The bare fact of a world change, or null. */
  worldChange: string | null
}

/** The most items one slice may return. */
export const HISTORY_DRAFT_ITEM_CAP = 8

/** Longest lead kept, in characters. */
const LEAD_MAX_CHARS = 120

/** Longest item text kept, in characters. */
const TEXT_MAX_CHARS = 1200

const HISTORY_DRAFT_SYSTEM = `You keep a running history for a body of ongoing stories and conversations. You are a neutral record-keeper: you write in the third person and the past tense, plainly, without flourish and without taking sides.

You are given a RUBRIC, written by the person who keeps this history. It says what counts as significant here. Follow it. Anything it does not call significant does not belong in the history, however vivid it was.

You are also given the STANDING FACTS (what is already true in this history), the LEADS of the most recent entries (so you do not record the same thing twice), and a stretch of DATED LINES from one conversation, labelled by speaker.

Return the significant things that happened in the dated lines as items. Returning no items is a correct and common answer: most stretches hold nothing the rubric asks for.

For each item:
  lead         3–10 words naming what happened (it will be shown in bold)
  text         1–4 sentences, third person, past tense, naming the people
               involved. Say only what the lines show; attribute claims and
               proposals to whoever made them.
  when         optional: a short phrase for when it happened, when the lines
               make it clear ("that evening", "on the third night at sea")
  world_change optional: when the item leaves something true in the world
               whether or not a given person knows how it came about (a
               building burned down, a title passed, a law changed), the bare
               fact in one present-tense sentence ("The mill on the river is
               gone."). Leave it out for anything that is only someone's
               experience, feeling or knowledge.

Do not repeat anything the recent leads or the standing facts already record. Do not invent detail.

Return a JSON array only, no prose and no code fences. If nothing qualifies, return [].`

/** The drafter's messages for one slice. */
export function buildHistoryDraftMessages(input: {
  rubric: string
  standingFacts: string
  recentLeads: readonly string[]
  chatTitle: string
  stretch: ReadonlyArray<StretchMessage>
  clock: ExtractionClock
}): LLMMessage[] {
  const rubric = input.rubric.trim() || '(No rubric has been written. Record only events that clearly change the course of the story.)'
  const standing = input.standingFacts.trim() || '(none yet)'
  const leads = input.recentLeads.length > 0
    ? input.recentLeads.map(l => `- ${l}`).join('\n')
    : '(none yet)'
  const user = [
    `CLOCK: current date/time ${renderClockStamp(input.clock)}; timeline mode ${input.clock.timelineMode}`,
    `RUBRIC:\n${rubric}`,
    `STANDING FACTS:\n${standing}`,
    `RECENT LEADS:\n${leads}`,
    `CONVERSATION: ${input.chatTitle}`,
    `DATED LINES:\n\n${renderStretch(input.stretch)}`,
  ].join('\n\n')
  return [
    { role: 'system', content: HISTORY_DRAFT_SYSTEM },
    { role: 'user', content: user },
  ]
}

function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.replace(/\s+/g, ' ').trim()
  return truncateText(trimmed, max, { trimEnd: true })
}

/** Strip Markdown bold markers a model may have put round a lead itself. */
function bareLead(value: string): string {
  return value.replace(/^\*+|\*+$/g, '').replace(/[.:]+$/, '').trim()
}

/** Coerce one parsed record into an item, or null when it has no lead or text. */
export function coerceHistoryDraftItem(raw: unknown): HistoryDraftItem | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const lead = bareLead(text(item.lead ?? item.title, LEAD_MAX_CHARS))
  const body = text(item.text ?? item.narrative ?? item.account, TEXT_MAX_CHARS)
  if (!lead || !body) return null
  const timePhrase = text(item.when ?? item.time ?? item.timePhrase, 80) || null
  const worldChange = text(item.world_change ?? item.worldChange, 400) || null
  return { lead, text: body, timePhrase, worldChange }
}

/**
 * Read the drafter's answer. An array of items, or an object carrying one
 * under `items`. Anything unreadable is no items: the sweep then files
 * nothing for this slice and moves on. Throws only when the text is not JSON
 * at all, so the caller can log the failure and leave the cursor where it is.
 */
/**
 * The error a drafting parser throws when the model sent back nothing at all.
 * A reasoning model can spend its whole output allowance thinking and answer
 * with an empty body; the drafters retry such a stretch in smaller pieces.
 */
export const EMPTY_DRAFT_ANSWER = 'The model sent back an empty answer (it may have spent its whole allowance thinking)'

/** Throw {@link EMPTY_DRAFT_ANSWER} when `raw` holds no answer. */
export function assertDraftAnswered(raw: string): void {
  if (raw.trim() === '') throw new Error(EMPTY_DRAFT_ANSWER)
}

/** Whether a failed drafting call failed for want of any answer. */
export function isEmptyDraftAnswer(error: string | null | undefined): boolean {
  return !!error && error.includes(EMPTY_DRAFT_ANSWER)
}

export function parseHistoryDraft(raw: string): HistoryDraftItem[] {
  assertDraftAnswered(raw)
  const parsed = parseLLMJson<unknown>(raw)
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items))
      ? (parsed as { items: unknown[] }).items
      : []
  const items: HistoryDraftItem[] = []
  const seen = new Set<string>()
  for (const entry of list) {
    const item = coerceHistoryDraftItem(entry)
    if (!item) continue
    const key = item.lead.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    items.push(item)
    if (items.length >= HISTORY_DRAFT_ITEM_CAP) break
  }
  return items
}
