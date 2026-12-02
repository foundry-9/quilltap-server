/**
 * The outward door: the one place that decides what any party is shown or
 * told about a character.
 *
 * Design of record: `docs/developer/features/disguises.md` (Phase 0). Rules:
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
  type OutwardCast,
  type OutwardSeat,
  type UserBinding,
  type LoadOutwardCastOptions,
  type BuildOutwardCastOptions,
  type OutwardCastChat,
} from './cast'
export { loadSpeakerNames, nameInForce, everySpeakerName, type SpeakerNames } from '@/lib/chat/speaker-names'
export { seatNameTerms, loadSeatNameTerms, type SeatNameTerms } from './seat-names'
export { outwardOfDisguise, disguisePhysicalDescription } from './disguised'
export { loadDisguiseLedger as loadOutwardLedger } from '@/lib/disguises/ledger-loader'
export { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger'
