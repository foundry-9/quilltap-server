/**
 * "Arrives as", one choice per arriving character: what a row says, what it
 * sends, and which rows the room will refuse. Shared by the React and the
 * Angular Disguises. Client-safe: pure.
 *
 * @module lib/ui/disguises/arrives-as
 */

import { foldItemName } from '@/lib/mount-index/item-rules'
import type { DisguiseSelection, DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import type { ReachableDisguise } from './reach'

export interface DisguiseSelectorCharacter {
  id: string
  name: string
}

/** characterId → the disguise the source chat has them in now. */
export type PreviousDisguises = Record<string, { name: string; portraitUrl: string | null }>

/** One row's choice. */
export interface RowChoice {
  mode: DisguiseSelectionMode
  /** `chosen`: the disguise, by its file. */
  key: string | null
  inOnIt: boolean
}

/** A disguise's key as a choice: its file, `mountPointId:path`. */
export function choiceKey(d: Pick<ReachableDisguise, 'mountPointId' | 'path'>): string {
  return `${d.mountPointId}:${d.path}`
}

/** The badge on a collapsed row. Pure. */
export function arrivesAsBadge(
  mode: DisguiseSelectionMode,
  chosenName: string | null,
  previousName: string | null,
): string {
  if (mode === 'chosen' && chosenName) return `As ${chosenName}`
  if (mode === 'previous_chat' && previousName) return `As before: ${previousName}`
  return 'As themself'
}

/** What one row would arrive as, for {@link arrivalClashes}. */
export interface ArrivingAs {
  character: DisguiseSelectorCharacter
  /** The disguise chosen, or null for a row arriving as themself (or as before). */
  chosen: Pick<ReachableDisguise, 'id' | 'name' | 'aliases'> | null
}

/**
 * The rows the room will refuse, as the server's room check would: a
 * disguise another row already chose, or a disguise answering to a name
 * another arriving seat answers to. characterId → the reason. The server is
 * the authority (it also sees the seats already in the chat); this only warns
 * before the operator sends. Pure.
 */
export function arrivalClashes(rows: readonly ArrivingAs[]): Map<string, string> {
  const clashes = new Map<string, string>()
  const termsOf = (row: ArrivingAs) =>
    row.chosen ? [row.chosen.name, ...(row.chosen.aliases ?? [])] : [row.character.name]
  rows.forEach((row, index) => {
    if (!row.chosen) return
    const earlier = rows.slice(0, index).find((other) => other.chosen?.id === row.chosen!.id)
    if (earlier) {
      clashes.set(row.character.id, `${row.chosen.name} is already chosen for ${earlier.character.name}.`)
      return
    }
    const mine = new Set(termsOf(row).map(foldItemName))
    for (const other of rows) {
      // The same disguise twice is the rule above, said once, on the later row.
      if (other === row || other.chosen?.id === row.chosen.id) continue
      const taken = termsOf(other).find((t) => mine.has(foldItemName(t)))
      if (taken) {
        clashes.set(row.character.id, `"${taken}" already belongs to someone arriving; ${row.character.name} would arrive as themself.`)
        return
      }
    }
  })
  return clashes
}

/** An untouched row's choice: the server's mode, or "as themself" when "as before" has nothing to mean. */
export function untouchedChoice(serverMode: DisguiseSelectionMode | undefined, hasPrevious: boolean): RowChoice {
  const mode = serverMode ?? 'none'
  return { mode: mode === 'previous_chat' && !hasPrevious ? 'none' : mode, key: null, inOnIt: false }
}

/**
 * The rows the operator changed and still in the cast, as the request sends
 * them. `poolOf(index)` is the pool of the character at that place in
 * `characters`. Pure.
 */
export function disguiseSelectionsOf(
  characters: readonly DisguiseSelectorCharacter[],
  changed: ReadonlyMap<string, RowChoice>,
  poolOf: (index: number) => readonly ReachableDisguise[],
): DisguiseSelection[] {
  const selections: DisguiseSelection[] = []
  const live = new Set(characters.map((c) => c.id))
  for (const [characterId, choice] of changed) {
    if (!live.has(characterId)) continue
    const selection: DisguiseSelection = { characterId, mode: choice.mode }
    if (choice.mode === 'chosen') {
      const index = characters.findIndex((c) => c.id === characterId)
      const d = poolOf(index).find((x) => choiceKey(x) === choice.key)
      if (!d) continue
      selection.disguise = { mountPointId: d.mountPointId, path: d.path }
    }
    if (choice.mode !== 'none' && choice.inOnIt) selection.inOnIt = 'everyone'
    selections.push(selection)
  }
  return selections
}
