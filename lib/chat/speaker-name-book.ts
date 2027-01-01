/**
 * The names a chat's seats have gone by, by time — pure and client-safe.
 *
 * A line carries the name it was spoken under: message rows store only a
 * `participantId`, and the name is resolved at read time as the one in force
 * for that seat at the row's `createdAt` (the disguise ledger's rule 1; the
 * avatar timeline's `avatarAt` applied to names). The server builds a book with
 * `loadSpeakerNames` (`lib/chat/speaker-names.ts`); the Salon builds one from
 * the ledger it reads.
 *
 * @module chat/speaker-name-book
 */

/** One stretch of time during which a seat went by a name other than its own. */
export interface NameSpan {
  /** ISO time the name took effect (inclusive). */
  from: string
  /** ISO time it stopped (exclusive); null while it is still in force. */
  to: string | null
  name: string
}

/**
 * participantId → the name in force **now**. Seats with no resolvable name
 * are absent. A line's own name is {@link nameInForce} with its `createdAt`:
 * a line carries the name it was spoken under (the disguise ledger's rule 1).
 */
export type SpeakerNames = ReadonlyMap<string, string>

/**
 * The names a chat's seats have gone by, by time. `get(participantId)` is the
 * name in force now; the spans and the seats' own names answer for any other
 * moment. Built only by {@link loadSpeakerNames}.
 */
export class SpeakerNameBook extends Map<string, string> {
  constructor(
    current: Iterable<readonly [string, string]>,
    /** participantId → the seat's own (character) name. */
    readonly ownNames: ReadonlyMap<string, string>,
    /** participantId → the spans in which it went by another name, oldest first. */
    readonly spans: ReadonlyMap<string, ReadonlyArray<NameSpan>>,
  ) {
    super(current)
  }
}

function isTime(at: string | null | undefined): at is string {
  return typeof at === 'string' && at.length > 0 && !Number.isNaN(Date.parse(at))
}

/**
 * The one name a seat went by at `at` — what a transcript line, a Staff
 * writer or a stream frame prints. A missing or unparsable `at` reads as
 * "now". Pure.
 */
export function nameInForce(
  names: SpeakerNames,
  participantId: string | null | undefined,
  at?: string | null,
): string | undefined {
  if (!participantId) return undefined
  if (!(names instanceof SpeakerNameBook) || !isTime(at)) return names.get(participantId)
  const spans = names.spans.get(participantId)
  if (spans) {
    const t = new Date(at).toISOString()
    for (const span of spans) {
      if (span.from <= t && (span.to === null || t < span.to)) return span.name
    }
  }
  return names.ownNames.get(participantId) ?? names.get(participantId)
}

/**
 * Every name the seats of a chat have gone by. Its `values()` are the names
 * in force now; this adds the earlier ones, for readers that match names in
 * old text.
 */
export function everySpeakerName(names: SpeakerNames): string[] {
  const all = new Set<string>(names.values())
  if (names instanceof SpeakerNameBook) {
    for (const n of names.ownNames.values()) all.add(n)
    for (const spans of names.spans.values()) for (const s of spans) all.add(s.name)
  }
  return [...all]
}

/** Every name one seat has gone by: its own first, then each it went by for a time. Pure. */
export function namesOfSeat(names: SpeakerNames, participantId: string): string[] {
  const all = new Set<string>()
  const add = (name: string | undefined) => { if (name) all.add(name) }
  if (names instanceof SpeakerNameBook) {
    add(names.ownNames.get(participantId))
    for (const span of names.spans.get(participantId) ?? []) add(span.name)
  }
  add(names.get(participantId))
  return [...all]
}

/**
 * How a prompt names the one it is for when its transcript may show that seat under
 * several names: "Ada", or "Ada (also called The Stranger)". Pure.
 */
export function seatNamesLabel(names: SpeakerNames, participantId: string | null | undefined, ownName: string): string {
  const others = (participantId ? namesOfSeat(names, participantId) : []).filter(name => name !== ownName)
  return others.length > 0 ? `${ownName} (also called ${others.join(', ')})` : ownName
}

/** What {@link isSignedBySeat} needs of a chat's participant row. */
export interface SignatureSeat {
  id: string
  characterId?: string | null
  /** When the seat was added to the chat. */
  createdAt?: string | null
}

/**
 * Whether something signed `name` at `at` is this seat's, when only the name
 * was stored. Two seats can go by one name in turn (a disguise passed from
 * hand to hand), so the time decides; two can also share it at once, and then
 * nothing tells them apart and the answer is no for both (#1017).
 *
 * `seats` are the chat's participants, removed ones included. A seat added
 * after `at` wrote nothing then; one missing from `seats`, or with no usable
 * time, counts as already seated. A seat that has left still counts, because an
 * import restamps its rows to a time after it went. Two seats of one character
 * (a merge can seat it again) are one writer.
 *
 * A time that does not place the seat under the name (an import's restamp;
 * older rows were signed with the real name even in disguise) still answers
 * yes when nobody else ever went by it.
 *
 * A renamed character is known only by its present name: the book keeps
 * disguise spans, not renames. What it signed under the old name therefore
 * reads as the work of whichever seat goes by that name now. Only a stored seat
 * id could tell, so this is for a note that has none (`participantId` null). Pure.
 */
export function isSignedBySeat(
  names: SpeakerNames,
  participantId: string,
  name: string,
  at: string | null | undefined,
  seats: ReadonlyArray<SignatureSeat> = [],
): boolean {
  const seatById = new Map(seats.map(seat => [seat.id, seat]))
  const characterId = seatById.get(participantId)?.characterId
  const isWriter = (id: string) =>
    id === participantId || (!!characterId && seatById.get(id)?.characterId === characterId)
  const wasSeated = (id: string) => {
    const since = seatById.get(id)?.createdAt
    return !isTime(at) || !isTime(since) || Date.parse(since) <= Date.parse(at)
  }

  const ids = [...names.keys()]
  const own = ids.filter(isWriter)
  const others = ids.filter(id => !isWriter(id))
  const wentByIt = (id: string) => wasSeated(id) && nameInForce(names, id, at) === name

  if (own.some(wentByIt)) return !others.some(wentByIt)
  if (!own.some(wasSeated)) return false
  if (!namesOfSeat(names, participantId).includes(name)) return false
  return !others.some(id => namesOfSeat(names, id).includes(name))
}
