/**
 * Why the New Chat dialog cannot start a chat as it stands — or `null` when
 * it can. The one statement of the dialog's rules: the Start Chat button and
 * the submit handler both ask it, and the server holds the same seat rules on
 * the resolved seats (`checkSeatRules`, `lib/chat/opening/cast.ts`).
 *
 * Pure and client-safe.
 *
 * Design of record: docs/developer/features/complete/new-chat-chat-as-or-autonomous.md
 *
 * @module lib/ui/new-chat/new-chat-blocker
 */

import { unreadableAutonomousReason } from './autonomous-room'
import type { ConnectionProfile, NewChatAutonomousState, SelectedCharacter } from './types'

export const NO_PROFILES_REASON = 'Add an AI provider to start a chat.'
export const NO_CAST_REASON = 'Choose the characters for this chat.'
export const NO_PLAYED_SEAT_REASON = 'Choose at least one character to chat as.'
export const NO_LLM_SEAT_REASON = 'Add at least one character for the AI to play.'
export const AUTONOMOUS_CAST_REASON = 'An autonomous room needs at least two characters.'

export function newChatBlocker(
  selectedCharacters: readonly SelectedCharacter[],
  /** The room's settings, `enabled` when the chat is to be one. */
  autonomous: NewChatAutonomousState,
  profiles: readonly ConnectionProfile[],
): string | null {
  if (profiles.length === 0) return NO_PROFILES_REASON
  if (selectedCharacters.length === 0) return NO_CAST_REASON
  const llm = selectedCharacters.filter((sc) => sc.controlledBy === 'llm')
  if (autonomous.enabled) {
    if (llm.length < 2) return AUTONOMOUS_CAST_REASON
  } else {
    if (!selectedCharacters.some((sc) => sc.controlledBy === 'user')) return NO_PLAYED_SEAT_REASON
    if (llm.length === 0) return NO_LLM_SEAT_REASON
  }
  const missing = llm.filter((sc) => !sc.connectionProfileId)
  if (missing.length > 0) {
    return `Choose a connection profile for ${missing.map((sc) => sc.character.name).join(', ')}.`
  }
  return autonomous.enabled ? unreadableAutonomousReason(autonomous) : null
}
