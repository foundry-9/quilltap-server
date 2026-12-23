/**
 * In Their Own Words, the parts both UIs share: which line is taken over for
 * review before it is sent, what the review knows of the seat, and the wording
 * of the cue on the portrait and the Send button.
 *
 * Client-only and pure.
 *
 * @module lib/ui/salon/impersonation-voice
 */

import { parseCarinaQuery } from '@/lib/chat/carina-parser'
import type { ImpersonationVoiceMode } from '@/lib/schemas/settings.types'

/** The minimum a gate decision needs to know about the speaking seat. */
export interface RehearsalSeat {
  id: string
  type: 'CHARACTER'
  controlledBy?: 'llm' | 'user'
}

export interface ShouldRehearseArgs {
  /** `chatSettings.impersonationVoiceMode`. */
  mode: ImpersonationVoiceMode
  /** The seat the composer will attribute this message to (`speakingSeat`). */
  seat: RehearsalSeat | null
  impersonatingParticipantIds: readonly string[]
  text: string
  /** True when the send carries only attachments / tool results and no prose. */
  hasAttachmentsOnly: boolean
  /** Set for the one resubmit that "Send as written" triggers. */
  bypassOnce: boolean
  /** The line is posted as established fact: its exact words are what is true. */
  establishedFact?: boolean
}

/**
 * The gate. True only when every condition holds; pure, so it can be tested
 * and reasoned about without a render.
 *
 * An owner seat (`controlledBy: 'user'`) never qualifies, even when it also
 * appears in the overlay list: the overlay is the one signal that says "this
 * character has a voice of their own that a model normally supplies".
 */
export function shouldRehearseImpersonatedLine({
  mode,
  seat,
  impersonatingParticipantIds,
  text,
  hasAttachmentsOnly,
  bypassOnce,
  establishedFact,
}: ShouldRehearseArgs): boolean {
  // An established fact is never rewritten in character: the exact words are
  // what is true.
  if (establishedFact) return false
  if (mode === 'off') return false
  if (bypassOnce) return false
  if (!seat) return false
  if (seat.type !== 'CHARACTER') return false
  if (seat.controlledBy === 'user') return false
  if (!impersonatingParticipantIds.includes(seat.id)) return false
  if (text.trim().length === 0) return false
  if (hasAttachmentsOnly) return false
  // A Carina address is machinery, not a line: `@Name:` routes to an answerer
  // and must survive verbatim. Rewriting it would rewrite the address.
  if (parseCarinaQuery(text)) return false
  return true
}

/** Everything the dialog needs about the seat it is rehearsing for. */
export interface RehearsalTarget {
  participantId: string
  characterName: string
  characterTitle?: string | null
  avatarSrc?: { defaultImage?: { id: string; filepath: string; url?: string } | null; avatarUrl?: string | null } | null
  /** The seat's own profile, used as the picker's default label. */
  profileName?: string | null
  modelName?: string | null
  systemPrompts?: Array<{ id: string; name: string; isDefault?: boolean }>
  selectedSystemPromptId?: string | null
}

/**
 * `draft` — open on the operator's words, no restatement requested (or the one
 * on screen was dropped by a picker change). `generating` / `review` — a
 * restatement is in flight / on screen (possibly empty after a failure).
 */
export type ImpersonationVoiceStage = 'idle' | 'draft' | 'generating' | 'review'

/** An armed In Their Own Words mode — what a send from this seat will do. */
export type VoiceRehearsalCue = Exclude<ImpersonationVoiceMode, 'off'>

/**
 * The one wording of the cue, shared by the portrait and the Send button so
 * the two can never describe different behaviour.
 */
export function voiceRehearsalTitle(cue: VoiceRehearsalCue, name: string, where: 'portrait' | 'send'): string {
  if (cue === 'always') {
    return where === 'portrait'
      ? `Speaking as ${name} — your draft goes to ${name} to say in their own words first`
      : `Sends your draft to ${name} to say in their own words first`
  }
  return where === 'portrait'
    ? `Speaking as ${name} — your draft opens for review; send it as written or have ${name} restate it`
    : `Opens your draft for review — send it as written or have ${name} restate it`
}
