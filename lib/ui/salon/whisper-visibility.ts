import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import type { Message } from './types'

type SystemSender = NonNullable<Message['systemSender']>

/** The kind of a note that something announced was not saved (`lib/services/undone-notifications/writer.ts`). */
const NOT_SAVED = 'edit-refused'

/**
 * The Librarian's notes about a document or a folder. One about a character's
 * vault is whispered so that the other characters do not read it; the documents
 * are the operator's, who sees the note as before (#1588).
 */
const DOCUMENT_NOTES = [
  'opened-by-user', 'opened-by-character', 'saved', 'renamed',
  ...['deleted', 'folder-created', 'folder-deleted', 'created', 'edited', 'moved', 'copied', 'blob-written']
    .flatMap(act => [`${act}-by-user`, `${act}-by-character`]),
]

/**
 * Staff whispers that render for the human operator even when "All Whispers"
 * is off, keyed by sender *and* `systemKind`.
 *
 * The distinction is scene content vs. operator machinery. A private roll, a
 * private Run Tool result, and the errors belonging to each are the table's
 * mechanics: they are whispered so the *characters* can't see them, and the
 * person running the table is the audience they exist for. Everything else a
 * Staff member whispers — the Commonplace Book's recall, Carina's answers to a
 * character, the Librarian, the Host — is addressed to a character as part of
 * the scene, and stays behind the toggle like any other whisper the human isn't
 * party to.
 *
 * Keep this narrow, and keep it keyed on the kind. A blanket `systemSender`
 * exemption once leaked the Commonplace Book's recall whispers into the flow;
 * narrowing it to a *sender* still leaked Prospero's `group-context` whispers,
 * which are him telling one character which group shelves they may read —
 * scene machinery addressed to a character, and the highest-volume whisper in
 * the app. Sender alone has now been the wrong granularity twice.
 */
export const OPERATOR_FACING_WHISPER_KINDS: ReadonlyMap<SystemSender, ReadonlySet<string>> =
  new Map<SystemSender, ReadonlySet<string>>([
    // The roll itself, and that something a tool had reported was not saved after
    // all, whichever Staff member says so: the store it was for is the operator's.
    ['pascal', new Set(['custom-tool-result', NOT_SAVED])],
    ['suparna', new Set([NOT_SAVED])],
    ['aurora', new Set([NOT_SAVED])],
    ['librarian', new Set([NOT_SAVED, ...DOCUMENT_NOTES])],
    ['lantern', new Set([NOT_SAVED])],
    // A private Run Tool result, and the two failure notices Prospero authors
    // on behalf of other subsystems — an error the operator cannot see is an
    // error they cannot act on.
    ['prospero', new Set(['tool-run', 'custom-tool-error', 'carina-error', NOT_SAVED])],
    // The Host's private word to a disguise's wearer and to those let in on it:
    // the true record of a change of face, which the operator made.
    ['host', new Set(['disguise-note'])],
  ])

/** Whether this Staff whisper is operator machinery rather than scene content. */
function isOperatorFacingStaffWhisper(
  msg: Pick<Message, 'systemSender' | 'systemKind'>,
): boolean {
  if (!msg.systemSender) return false
  const kinds = OPERATOR_FACING_WHISPER_KINDS.get(msg.systemSender)
  if (!kinds) return false
  // A legacy row with no stored kind keeps the old sender-level behaviour
  // rather than vanishing from a view the operator is used to.
  // Only for the two whose whispers were shown by sender before kinds were stored:
  // the other Staff's are mostly scene content, and theirs stay behind the toggle.
  if (!msg.systemKind) return msg.systemSender === 'pascal' || msg.systemSender === 'prospero'
  return kinds.has(msg.systemKind)
}

/**
 * Whether a message is an ad-hoc announcement the operator wrote themselves
 * (Insert Announcement composer). `systemKind: 'announcement'` is set by
 * exactly one writer — `lib/services/announcer/writer.ts` — so it is the
 * marker for "the human at the keyboard authored this", whichever Staff member
 * or invented name it wears.
 *
 * These are never hidden and never dimmed. A whispered announcement has no
 * `participantId` to match the author against, so without this it would vanish
 * the instant the operator posted it: they'd type a private aside, send it, and
 * watch nothing appear.
 */
export function isOperatorAuthoredAnnouncement(
  msg: Pick<Message, 'systemKind'>,
): boolean {
  return msg.systemKind === 'announcement'
}

/**
 * The display name shown after "whispered to" for one target id.
 *
 * A private user-initiated run — a Pascal custom-tool or a Run Tool call made
 * with `private: true` — is whispered to the *operator's own userId*, chosen
 * deliberately because it is not a participant id, so every character's context
 * filter excludes it (see `server/routes/v1/chats/[id]/custom-tools/route.ts`).
 * That id is therefore never in `participantNames`, which is keyed only by
 * character participants, so it used to fall to "unknown" — the operator's own
 * private roll read as "whispered to unknown" (Bug 30). Resolve the operator's
 * own id to "you"; a real participant id resolves to its name; anything else
 * keeps the "unknown" fallback.
 */
export function resolveWhisperTargetLabel(
  targetId: string,
  participantNames: Record<string, string> | undefined,
  currentUserId: string | null | undefined,
): string {
  if (currentUserId && targetId === currentUserId) return 'you'
  return participantNames?.[targetId] || 'unknown'
}

/** The seats through which the human is party to a whisper. */
export interface OperatorSeats {
  /** Participant ids the human owns — they see their own whispers either way. */
  userParticipantIds: ReadonlySet<string>
  /**
   * Participant ids the human has taken over for now ("Speak as"). An overlay:
   * those seats stay AI-controlled, so they are never in `userParticipantIds`.
   */
  takenOverParticipantIds?: ReadonlySet<string>
}

interface WhisperAudience extends OperatorSeats {
  /** The "All Whispers" toggle: when on, nothing is filtered. */
  showAllWhispers: boolean
}

/**
 * Whether the human is the author or a target of a whisper.
 *
 * - A line they typed (`role: 'USER'`, filed under whichever seat they spoke
 *   from) is theirs for good, also after a taken-over seat is released (#881).
 * - Anything from or to a seat they own is theirs.
 * - So is anything addressed to their own id, which is no seat's: a private row
 *   with no seat to receive it (`seatsOrOperator`).
 * - A character's whisper from or to a seat they have taken over is theirs
 *   while they hold it. Staff whispers to that seat are not: the seat was the
 *   model's until now, and its whole backlog of recall whispers would appear.
 */
export function isOperatorPartyToWhisper(
  msg: Pick<Message, 'role' | 'systemSender' | 'participantId' | 'targetParticipantIds'>,
  { userParticipantIds, takenOverParticipantIds }: OperatorSeats,
): boolean {
  if (msg.role === 'USER' && !msg.systemSender) return true
  if (msg.targetParticipantIds?.includes(SINGLE_USER_ID)) return true

  const isPartyThrough = (seats: ReadonlySet<string>): boolean =>
    (!!msg.participantId && seats.has(msg.participantId)) ||
    !!msg.targetParticipantIds?.some(id => seats.has(id))

  if (isPartyThrough(userParticipantIds)) return true
  return !msg.systemSender && !!takenOverParticipantIds && isPartyThrough(takenOverParticipantIds)
}

/**
 * Whether a message belongs in the human's rendered flow.
 *
 * This governs display only. What each character can see is decided
 * server-side from `targetParticipantIds` when their context is built — a
 * message shown here was never added to anyone's context by being shown.
 */
export function isMessageVisibleToOperator(
  msg: Pick<Message, 'role' | 'systemSender' | 'systemKind' | 'participantId' | 'targetParticipantIds'>,
  { showAllWhispers, ...seats }: WhisperAudience,
): boolean {
  // Not a whisper at all — public scene content.
  if (!msg.targetParticipantIds || msg.targetParticipantIds.length === 0) return true

  if (showAllWhispers) return true

  // The operator's own aside, whoever it is signed by.
  if (isOperatorAuthoredAnnouncement(msg)) return true

  if (isOperatorFacingStaffWhisper(msg)) return true

  // What a character's tool did is private from the other characters, never
  // from the person running the table, seat of their own or not.
  if (msg.role === 'TOOL') return true

  return isOperatorPartyToWhisper(msg, seats)
}
