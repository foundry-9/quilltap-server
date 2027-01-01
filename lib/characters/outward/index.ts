/**
 * The outward door: the one place that decides what any party is shown or
 * told about a character.
 *
 * Design of record: `docs/developer/features/complete/disguises.md` (Phase 0). Rules:
 * `docs/developer/rules/characters.md` ("The outward door").
 *
 * @module characters/outward
 */

export type { OutwardCharacter, OutwardFields, OutwardViewer } from './types'
export { ROOM_VIEWER, OPERATOR_VIEWER, seatViewer } from './types'
export { outwardOf, type OutwardSubject, type OutwardOfOptions } from './outward-of'
export {
  loadOutwardCast,
  buildOutwardCast,
  loadUserBinding,
  speakingAsSeat,
  type OutwardCast,
  type OutwardSeat,
  type UserBinding,
  type UserBindingOptions,
  type SpeakingAs,
  type LoadOutwardCastOptions,
  type BuildOutwardCastOptions,
  type OutwardCastChat,
} from './cast'
export { loadSpeakerNames, nameInForce, everySpeakerName, type SpeakerNames } from '@/lib/chat/speaker-names'
export { seatNameTerms, loadSeatNameTerms, type SeatNameTerms } from './seat-names'
export { findReceivingSeat, matchSeatsByOutwardName, severalGoByMessage, type ReceivingSeat } from './receiving-seat'
export { outwardOfDisguise, disguisePhysicalDescription } from './disguised'
export { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger'
