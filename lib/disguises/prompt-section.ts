/**
 * The `disguise` trailing section — what a seat is told about disguises in
 * the room, read from the ledger at read time.
 *
 * - To the **wearer**: "## Your disguise" — who they are, who they appear to
 *   be, who knows, how the disguise appears, the notes for the part, and the
 *   disguises they wore here before.
 * - To a seat **in on** someone else's disguise: "## Who is who" — P is W in
 *   disguise, and whether the others know; and the earlier disguises of this
 *   chat it knows the truth of. This is also what keeps a reveal alive after
 *   the Host's row has been folded out of history (the summary never carries
 *   the mapping).
 * - To anyone else: nothing. **Empty-is-absent**: a chat with no wearings, or
 *   a seat with nothing to be told, builds a byte-identical turn.
 *
 * The section may use the word "disguise". Nothing a seat not in on it reads
 * may. Reads only, never throws. Pure: the caller supplies the ledger (from
 * the outward cast) and the seats' own names.
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The wearer's prompt").
 *
 * @module disguises/prompt-section
 */

import type { DisguiseLedger, Wearing } from './ledger'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'

export interface DisguiseSectionInput {
  ledger: DisguiseLedger
  /** The responding seat. */
  participantId: string
  /** participantId → the seat's own (real) name. */
  ownNames: ReadonlyMap<string, string>
  /** participantId → the name the seat goes by now. */
  namesNow: ReadonlyMap<string, string>
  /** Present seats (for "everyone present" and who else knows). */
  presentParticipantIds: readonly string[]
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function appearanceLines(s: DisguiseSnapshot): string[] {
  const lines: string[] = []
  if (s.aliases.length > 0) lines.push(`- Also known as: ${s.aliases.join(', ')}`)
  if (s.pronouns) lines.push(`- Pronouns: ${s.pronouns.subject}/${s.pronouns.object}/${s.pronouns.possessive}`)
  if (s.age !== null && s.age !== undefined) lines.push(`- Age: ${s.age}`)
  if (s.identity?.trim()) lines.push(`- Known as: ${s.identity.trim()}`)
  if (s.description?.trim()) lines.push(`- Manner: ${s.description.trim()}`)
  if (s.physicalDescription?.trim()) lines.push(`- Appearance: ${s.physicalDescription.trim()}`)
  return lines
}

function wearerSection(input: DisguiseSectionInput, current: Wearing | null, past: Wearing[]): string {
  const { ledger, participantId, ownNames, namesNow, presentParticipantIds } = input
  const w = ownNames.get(participantId) ?? 'you'
  const lines: string[] = []
  if (current) {
    const p = current.snapshot.name
    lines.push('## Your disguise')
    lines.push(
      `You are ${w}. In this conversation you are disguised as ${p}. Everyone else sees and hears ${p}, and your lines appear under that name. Nothing of your own looks or manner shows. Answer to the name and keep to the part unless you decide to give yourself away.`,
    )
    const who = ledger.audience(current)
    if (who.everyone) {
      lines.push('Everyone present knows it is you.')
    } else {
      const knowers = presentParticipantIds
        .filter(id => id !== participantId && who.seats.has(id))
        .map(id => namesNow.get(id))
        .filter((n): n is string => !!n)
      lines.push(knowers.length > 0 ? `${listNames(knowers)} ${knowers.length === 1 ? 'knows' : 'know'} who you are; nobody else does.` : 'Nobody present knows who you are.')
    }
    const looks = appearanceLines(current.snapshot)
    if (looks.length > 0) {
      lines.push(`How ${p} appears to them:`)
      lines.push(...looks)
    }
    if (current.snapshot.wearerNotes?.trim()) lines.push(`For the part: ${current.snapshot.wearerNotes.trim()}`)
  } else {
    lines.push('## Your disguises')
    lines.push(`You are ${w}, and you appear to the others as yourself now.`)
  }
  if (past.length > 0) {
    const earlier = past.map(wearing => `as ${wearing.snapshot.name}`)
    lines.push(`Earlier in this conversation you appeared to the others ${listNames(earlier)}; at other times, as yourself. Lines spoken under those names were yours.`)
  }
  return lines.join('\n')
}

/** The section for one seat, or '' when it has nothing to be told. */
export function buildDisguiseSection(input: DisguiseSectionInput): string {
  const { ledger, participantId, ownNames, presentParticipantIds } = input
  if (ledger.isEmpty) return ''
  const viewer = { kind: 'seat' as const, participantId }

  const mine = ledger.wearingsOf(participantId)
  const current = ledger.currentWearing(participantId)
  const past = mine.filter(w => w !== current)
  const parts: string[] = []
  if (current || past.length > 0) parts.push(wearerSection(input, current, past))

  // Someone else's disguises this seat knows the truth of.
  const whoLines: string[] = []
  const present = new Set(presentParticipantIds)
  for (const seatId of new Set(ledger.rows.map(r => r.participantId))) {
    if (seatId === participantId) continue
    const w = ownNames.get(seatId)
    if (!w) continue
    for (const wearing of ledger.wearingsOf(seatId)) {
      if (!ledger.knows(wearing, viewer)) continue
      const p = wearing.snapshot.name
      if (wearing.to === null && present.has(seatId)) {
        const who = ledger.audience(wearing)
        const othersKnow = who.everyone || presentParticipantIds
          .filter(id => id !== participantId && id !== seatId)
          .every(id => who.seats.has(id))
        whoLines.push(`${p} is ${w} in disguise. ${othersKnow ? 'Everyone present knows.' : 'The others present do not know.'}`)
      } else {
        whoLines.push(`${p}, who was here earlier, was ${w} in disguise.`)
      }
    }
  }
  if (whoLines.length > 0) parts.push(['## Who is who', ...whoLines].join('\n'))
  return parts.join('\n\n')
}
