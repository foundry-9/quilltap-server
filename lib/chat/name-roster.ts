/**
 * Whose name is this? The one place a name found in text is given to a person.
 *
 * `buildNameMatcher` (`name-mentions.ts`) finds one set of names. Asked person
 * by person, it lets "Marie" claim the first word of "Marie Red Cloud", so
 * every mention of the one was also a mention of the other. A roster pools the
 * names and aliases of everyone who may be meant into one matcher, reads the
 * longest name at each place in the text, and gives each stretch of text to
 * one person:
 *
 * 1. **The longest name wins.** "Marie Red Cloud" is read whole; the "Marie"
 *    inside it is never read on its own.
 * 2. **A name outranks an alias.** Where one person is called "Marie" and
 *    another only answers to it, a bare "Marie" is the first.
 * 3. **Someone in the room outranks someone who is not**, between two people
 *    who hold the term the same way.
 * 4. **A live character outranks an archived one**, all else being equal: a
 *    character archived and made again does not tie with their own tombstone.
 * 5. **Otherwise nobody owns it.** The term lists everyone still tied
 *    (`contenders`), and the caller says so or passes over it. Nothing guesses.
 *
 * The roster must hold everyone whose name could be read in the text, not only
 * the people the caller means to report: a name that is the responder's, or
 * someone's in the room, is theirs and so is nobody else's.
 *
 * Pure and client-safe.
 *
 * @module lib/chat/name-roster
 */

import { buildNameMatcher } from '@/lib/chat/name-mentions'

/** Someone a name in the text may mean. */
export interface RosterPerson {
  id: string
  name: string
  aliases?: ReadonlyArray<string | null | undefined> | null
  /** In the room. Breaks a tie between two people who hold a term the same way. */
  inRoom?: boolean
  /** Archived. Loses a tie to someone who is not, all else being equal. */
  archived?: boolean
}

/** One name or alias on the roster, and who it means. */
export interface RosterTerm<P extends RosterPerson = RosterPerson> {
  /** The term as its first holder spells it. */
  text: string
  /** Who the term means, or null when two or more people are tied for it. */
  owner: P | null
  /** The strongest holders: one when the term is owned, everyone tied otherwise. */
  contenders: P[]
  /** People who answer to the term but lost it to a stronger holder. */
  outranked: P[]
}

/** One matcher over everyone's names. */
export interface NameRoster<P extends RosterPerson = RosterPerson> {
  /** Null when nobody on the roster has a usable name. */
  regex: RegExp | null
  /** Folded term → the term. */
  terms: ReadonlyMap<string, RosterTerm<P>>
  caseInsensitive: boolean
}

/** One name read in a text. */
export interface RosterHit<P extends RosterPerson = RosterPerson> {
  index: number
  /** The name as written. */
  text: string
  term: RosterTerm<P>
}

const NAME_RANK = 4
const IN_ROOM_RANK = 2
const LIVE_RANK = 1

function foldTerm(term: string, caseInsensitive: boolean): string {
  const trimmed = term.trim()
  return caseInsensitive ? trimmed.toLowerCase() : trimmed
}

/**
 * Build the roster for `people`. Case-sensitive unless `caseInsensitive` is
 * set, as `buildNameMatcher` is: a person's alias ("Doc", "Ember") is a common
 * word in lower case. A person listed twice (by `id`) holds each term once, the
 * strongest way.
 */
export function buildNameRoster<P extends RosterPerson>(
  people: ReadonlyArray<P>,
  opts: { caseInsensitive?: boolean } = {},
): NameRoster<P> {
  const caseInsensitive = opts.caseInsensitive === true
  const held = new Map<string, { text: string; claims: Map<string, { person: P; rank: number }> }>()
  const claim = (raw: string | null | undefined, person: P, viaName: boolean) => {
    const text = raw?.trim()
    if (!text) return
    const key = foldTerm(text, caseInsensitive)
    let entry = held.get(key)
    if (!entry) {
      entry = { text, claims: new Map() }
      held.set(key, entry)
    }
    const rank =
      (viaName ? NAME_RANK : 0) + (person.inRoom ? IN_ROOM_RANK : 0) + (person.archived ? 0 : LIVE_RANK)
    const prior = entry.claims.get(person.id)
    if (!prior || rank > prior.rank) entry.claims.set(person.id, { person, rank })
  }
  for (const person of people) {
    claim(person.name, person, true)
    for (const alias of person.aliases ?? []) claim(alias, person, false)
  }

  const terms = new Map<string, RosterTerm<P>>()
  for (const [key, entry] of held) {
    const claims = Array.from(entry.claims.values())
    const top = claims.reduce((best, c) => Math.max(best, c.rank), 0)
    const contenders = claims.filter(c => c.rank === top).map(c => c.person)
    terms.set(key, {
      text: entry.text,
      owner: contenders.length === 1 ? contenders[0] : null,
      contenders,
      outranked: claims.filter(c => c.rank < top).map(c => c.person),
    })
  }

  return {
    regex: buildNameMatcher(Array.from(terms.values(), t => t.text), { caseInsensitive }),
    terms,
    caseInsensitive,
  }
}

/**
 * Every name read in `text`, in order. Each stretch of text is read once, as
 * the longest name that fits there.
 */
export function scanNames<P extends RosterPerson>(
  text: string | null | undefined,
  roster: NameRoster<P>,
): RosterHit<P>[] {
  if (!text || !roster.regex) return []
  const hits: RosterHit<P>[] = []
  roster.regex.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = roster.regex.exec(text)) !== null) {
    const term = roster.terms.get(foldTerm(m[0], roster.caseInsensitive))
    if (term) hits.push({ index: m.index, text: m[0], term })
  }
  return hits
}

/** The name read at `offset` in `hits` (one scan of a text), if any. */
export function hitAt<P extends RosterPerson>(hits: ReadonlyArray<RosterHit<P>>, offset: number): RosterHit<P> | null {
  return hits.find(h => h.index <= offset && offset < h.index + h.text.length) ?? null
}

/** True when `person` is who the term means, or one of those tied for it. */
export function mayMean<P extends RosterPerson>(term: RosterTerm<P>, personId: string): boolean {
  return term.contenders.some(p => p.id === personId)
}

/**
 * The roster's longer names that hold `text` as whole words inside them:
 * "Marie Red Cloud" and "Grandma Marie" for "Marie". Wherever one of them is
 * written, `text` is not being read on its own.
 */
export function longerTerms<P extends RosterPerson>(roster: NameRoster<P>, text: string): RosterTerm<P>[] {
  const key = foldTerm(text, roster.caseInsensitive)
  if (!key) return []
  const inner = buildNameMatcher([text], { caseInsensitive: roster.caseInsensitive })
  if (!inner) return []
  const out: RosterTerm<P>[] = []
  for (const [k, term] of roster.terms) {
    if (k.length <= key.length || !k.includes(key)) continue
    inner.lastIndex = 0
    if (inner.test(term.text)) out.push(term)
  }
  return out
}

/** The roster's shorter names found as whole words inside `text`: "Marie" for "Marie Red Cloud". */
export function shorterTerms<P extends RosterPerson>(roster: NameRoster<P>, text: string): RosterTerm<P>[] {
  const key = foldTerm(text, roster.caseInsensitive)
  if (!key) return []
  const out: RosterTerm<P>[] = []
  for (const [k, term] of roster.terms) {
    if (k.length >= key.length || !key.includes(k)) continue
    const inner = buildNameMatcher([term.text], { caseInsensitive: roster.caseInsensitive })
    if (inner && inner.test(text)) out.push(term)
  }
  return out
}
