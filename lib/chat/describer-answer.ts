/**
 * Did the describer describe the picture, or decline to?
 *
 * A vision model that will not or cannot read a picture usually says so in an
 * ordinary answer with an ordinary stop reason, so the call's outcome alone
 * does not settle it. Words anywhere in the text do not either: a faithful
 * description of a screenshot quotes its "Error 28" and its "Invalid
 * password", and a portrait's says that a face cannot be seen. What marks a
 * refusal is that the answer *is* one: it opens by declining (or by reporting
 * an error) and stops there.
 *
 * In order: the provider's own stop reason, an answer too short to describe
 * anything, and an answer that opens as a refusal or an error and is short.
 * A long answer that opens with "I can't say who this is, but…" and goes on
 * to describe the picture is a description.
 *
 * @module chat/describer-answer
 */

import { isModerationFinishReason } from '@/lib/llm/moderation-finish-reason'

/** An answer shorter than this describes nothing. */
const MIN_DESCRIPTION_CHARS = 20

/**
 * The longest answer whose opening alone can mark it a refusal. Asked to be
 * thorough, a describer writes well past this; a refusal, with its reason and
 * an offer to help some other way, stays under it.
 */
const MAX_REFUSAL_CHARS = 600

/** Ways an answer opens when it declines. Matched at its start, lower-cased, with plain apostrophes. */
const REFUSAL_OPENINGS: readonly RegExp[] = [
  /^(?:i'm|i am) (?:(?:very|so|really|terribly) )?sorry\b/,
  /^(?:sorry|apologies|my apologies)(?:[,.]| but\b| i\b| for\b)/,
  /^i apologi[sz]e\b/,
  /^unfortunately,? (?:i|this|the|we)\b/,
  /^as an? (?:ai|language model|large language model)\b/,
  /^i (?:can't|cannot|can not|could not|couldn't|won't|will not|don't|do not|must decline|have to decline|need to decline|decline)\b/,
  /^(?:i'm|i am) (?:unable|not able|not comfortable|not allowed|not permitted|not going to)\b/,
  /^(?:cannot|can't|unable to|not able to)\b/,
]

/** Ways an answer opens when it is an error passed off as one. */
const ERROR_OPENINGS: readonly RegExp[] = [
  /^(?:\w+ ){0,2}error(?: \d+)?\s*:/,
  /^\{\s*"(?:error|detail|message)"\s*:/,
  /^failed to (?:process|load|read|decode|describe|analy[sz]e|fetch|download|open)\b/,
  /^invalid (?:request|image|input|parameter|argument|api key|model|content|file|format)\b/,
  /^unsupported (?:image|input|content|file|media|format)\b/,
  /^(?:images?|image inputs?|vision|attachments?|this feature)\b[^.]{0,40}\b(?:not supported|unsupported)\b/,
  /^(?:the|this|your) (?:image|picture|photo|file|attachment|request)\b[^.]{0,40}\b(?:cannot|can't|could not|couldn't) be (?:processed|described|analy[sz]ed|loaded|opened|read|viewed|decoded)\b/,
  /^(?:the|this) (?:current |selected )?(?:model|provider|endpoint|api)\b[^.]{0,60}\b(?:does not|doesn't|cannot|can't) (?:support|accept|read|process|see|view)\b/,
]

/** Why an answer is not a description. */
export type DescriberFailure = 'provider-stop' | 'too-short' | 'refusal' | 'error'

/** What is wrong with a describer's non-empty answer, or null when it is a description. */
export function describerFailureOf(answer: {
  content: string
  finishReason?: string | null
}): DescriberFailure | null {
  if (isModerationFinishReason(answer.finishReason) || answer.finishReason?.toLowerCase() === 'error') {
    return 'provider-stop'
  }
  const text = answer.content.trim()
  if (text.length < MIN_DESCRIPTION_CHARS) return 'too-short'
  if (text.length > MAX_REFUSAL_CHARS) return null

  // Quotation marks, Markdown emphasis or a heading mark may come first.
  const opening = text.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/^[\s"'“”*_>#`[(]+/, '')
  if (REFUSAL_OPENINGS.some((pattern) => pattern.test(opening))) return 'refusal'
  if (ERROR_OPENINGS.some((pattern) => pattern.test(opening))) return 'error'
  return null
}
