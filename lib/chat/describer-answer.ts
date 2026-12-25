/**
 * Did the describer describe the picture, or decline to?
 *
 * A vision model that will not or cannot read a picture usually says so in an
 * ordinary answer with an ordinary stop reason, so the call's outcome alone
 * does not settle it. Words anywhere in the text do not either: a faithful
 * description of a screenshot quotes its "Error 28" and its "Invalid
 * password", and a portrait's says that a face cannot be seen. What marks a
 * refusal is that the answer *is* one: it opens by declining (or by reporting
 * an error) and never gets to the picture.
 *
 * In order: the provider's own stop reason, an answer too short to describe
 * anything, and an answer that opens as a refusal or an error and is short.
 * A long answer that opens with "I can't say who this is, but…" and goes on
 * to describe the picture is a description; one that opens so and spends most
 * of its length on reasons and offers to the reader is a refusal at length.
 *
 * @module chat/describer-answer
 */

import { isModerationFinishReason } from '@/lib/llm/moderation-finish-reason'

/** An answer shorter than this describes nothing. */
const MIN_DESCRIPTION_CHARS = 20

/**
 * The longest answer whose opening alone can mark it a refusal. Asked to be
 * thorough, a describer writes well past this; most refusals, with a reason
 * and an offer to help some other way, stay under it. A longer answer that
 * opens as a refusal is judged by {@link goesOnToDescribe}.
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

/** Speaks of the describer or its reader, not of the picture. */
const EXCHANGE = /\b(?:i|me|my|you|your|we|our)\b/

/** Gives the grounds for declining, often without an "I" or a "you". */
const GROUNDS = /\b(?:guidelines?|polic(?:y|ies)|describing|descriptions?|(?:explicit|graphic) (?:content|material))\b/

/** The describer itself declines, as against a face that "can't be made out". */
const DECLINES = /\b(?:(?:i|we) (?:can't|cannot|can not|couldn't|won't)|(?:i'm|i am|we're|we are) (?:unable|not able))\b/

/** Speaks of the describer or its reader, yet tells what the picture holds. */
const SIGHTINGS: readonly RegExp[] = [
  /\b(?:i|we|you)(?:'ll|'d)? (?:(?:can|could|do|will|would|may|might|also|still|clearly) )*(?:see|notice|observe|find|spot|make out|say|think|guess)\b(?! (?:why|how|that you|you|your|it|this|these|another)\b)/,
  /\b(?:your (?:eyes?|gaze|attention)|my (?:impression|guess))\b/,
  /^(?:the|this|your) (?:image|picture|photo|photograph|screenshot)\b.*\b(?:shows|depicts|features|captures)\b/,
]

/** Introduces what the describer would do instead… */
const OFFER = /\b(?:help|assist|offer|happy to|glad to|instead|(?:can|could) (?:still )?do|try|suggest|options?|alternatives?)\b/

/** …unless what follows is said to be the description itself. */
const INTRODUCES_DESCRIPTION = /\b(?:describe|description|see|visible|notice|observe|shows?)\b/

const LIST_ITEM = /^(?:[-*+\u2022]|\d+[.)])\s+/

/**
 * Whether an answer that opened by declining went on to describe the picture:
 * at least half of it is about the picture, not about the describer and its
 * reader. A refusal is grounds, apologies and offers ("I", "you", "policy"); a
 * description is about what is there. Only for an answer already known to open
 * as a refusal, and in doubt it is a description.
 *
 * @param text the answer, lower-cased, with plain apostrophes
 */
function goesOnToDescribe(text: string): boolean {
  let total = 0
  let describing = 0
  let underOffer = false

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    total += line.length
    // The items of "I can help with:" are offers, whatever they say.
    if (underOffer && LIST_ITEM.test(line)) continue
    underOffer = false

    for (const clause of line.split(/(?<=[.!?:])\s+|,?\s+(?=but\b)/)) {
      if (underOffer) break // the rest of a line such as "I could help with: colors, shapes"
      // Words quoted from the picture are the picture's.
      const said = clause.replace(/"[^"]*"|\u201c[^\u201d]*\u201d/g, '')
      const isExchange =
        GROUNDS.test(said) ||
        (EXCHANGE.test(said) && (DECLINES.test(said) || !SIGHTINGS.some((pattern) => pattern.test(said))))
      if (!isExchange) describing += clause.length
      underOffer =
        isExchange && /:[*_]*$/.test(said) && OFFER.test(said) && !INTRODUCES_DESCRIPTION.test(said)
    }
  }
  return describing * 2 >= total
}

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

  const plain = text.toLowerCase().replace(/[\u2018\u2019]/g, "'")
  // Quotation marks, Markdown emphasis or a heading mark may come first.
  const opening = plain.replace(/^[\s"'“”*_>#`[(]+/, '')
  const isShort = text.length <= MAX_REFUSAL_CHARS
  if (REFUSAL_OPENINGS.some((pattern) => pattern.test(opening))) {
    return isShort || !goesOnToDescribe(plain) ? 'refusal' : null
  }
  if (isShort && ERROR_OPENINGS.some((pattern) => pattern.test(opening))) return 'error'
  return null
}
