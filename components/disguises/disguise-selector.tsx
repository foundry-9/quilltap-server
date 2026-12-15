'use client'

/**
 * Disguise Selector — "Arrives as", one row per arriving character, mounted
 * directly under Starting Outfit in New Chat, Add Character and Merge From.
 *
 * Each row opens on the server's mode (`defaultModes`, from the casting
 * defaults' `disguiseModes`; `defaultDisguiseMode` in `arrival.ts` is the one
 * rule): as themself, or — for a continuation, a merge or a returning seat —
 * as before, in the disguise the source chat has them in now
 * (`previousDisguises`). Expanded, a row lists the disguises the character
 * can reach, grouped by shelf, with a preview, and "The company knows who it
 * is" (off by default). The selector reports only the rows the operator
 * changed, so the server applies its own rule to the rest.
 *
 * A row is hidden for a character with no reachable disguise and no previous
 * one; the block is hidden when every row is.
 *
 * Modelled on `components/wardrobe/outfit-selector.tsx`.
 * Design of record: docs/developer/features/complete/disguises.md ("Arrivals").
 *
 * @module components/disguises/disguise-selector
 */

import { useEffect, useMemo, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Icon } from '@/components/ui/icon'
import {
  groupDisguisesByShelf,
  reachableDisguisesQuery,
  type ReachableDisguise,
} from '@/lib/hooks/use-reachable-disguises'
import { disguiseOriginLabel } from '@/lib/disguises/container'
import { foldItemName } from '@/lib/mount-index/item-rules'
import type { DisguiseSelection, DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import { DisguisePortrait, DisguisePreview, disguisePortraitUrl } from './disguise-preview'

export type { DisguiseSelection }

export interface DisguiseSelectorCharacter {
  id: string
  name: string
}

/** characterId → the disguise the source chat has them in now. */
export type PreviousDisguises = Record<string, { name: string; portraitUrl: string | null }>

export interface DisguiseSelectorProps {
  /** The arriving characters. */
  characters: DisguiseSelectorCharacter[]
  /** Called with the rows the operator changed (an untouched row is absent). */
  onSelectionsChange: (selections: DisguiseSelection[]) => void
  /** characterId → the mode the server gives that seat untouched (`disguiseModes`). */
  defaultModes?: Record<string, DisguiseSelectionMode> | null
  /** characterId → the disguise "as before" means. */
  previousDisguises?: PreviousDisguises | null
  disabled?: boolean
  /** The project the chat will belong to (its shelf is reachable). */
  projectId?: string | null
  /** An existing chat (Add Character, Merge From): its project is resolved server-side. */
  chatId?: string | null
}

/** One row's choice. */
interface RowChoice {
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

interface RowProps {
  character: DisguiseSelectorCharacter
  disguises: ReachableDisguise[]
  loading: boolean
  previous: { name: string; portraitUrl: string | null } | null
  choice: RowChoice
  onChange: (choice: RowChoice) => void
  /** Why the room will refuse this row's disguise, if it will. */
  clash?: string | null
  disabled?: boolean
}

function CharacterDisguiseRow({ character, disguises, loading, previous, choice, onChange, clash, disabled }: Readonly<RowProps>) {
  const [expanded, setExpanded] = useState(false)
  const shelves = useMemo(() => groupDisguisesByShelf(disguises), [disguises])
  const chosen = choice.mode === 'chosen' ? disguises.find((d) => choiceKey(d) === choice.key) ?? null : null
  const badge = arrivesAsBadge(choice.mode, chosen?.name ?? null, previous?.name ?? null)
  const radioName = `disguise-mode-${character.id}`
  const inOnItId = `disguise-in-on-it-${character.id}`

  return (
    <div className="qt-disguise-selector-row" data-testid={`disguise-selector-row-${character.id}`}>
      <button
        type="button"
        className="qt-disguise-selector-header"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        disabled={disabled}
      >
        <span className="text-sm font-medium qt-text-primary">{character.name}</span>
        <span className="flex items-center gap-2">
          <span className="qt-text-xs" data-testid="disguise-selector-badge">{badge}</span>
          <Icon name="chevron-down" className={`w-4 h-4 qt-text-secondary transition-transform ${expanded ? 'rotate-180' : ''}`} />
        </span>
      </button>
      {clash && (
        <p className="qt-hint qt-text-warning" role="alert" data-testid="disguise-selector-clash">
          {clash}
        </p>
      )}

      {expanded && (
        <div className="mt-3 space-y-2" role="radiogroup" aria-label={`How ${character.name} arrives`}>
          <label className="qt-choice-label">
            <input
              type="radio"
              name={radioName}
              className="qt-radio"
              checked={choice.mode === 'none'}
              onChange={() => onChange({ mode: 'none', key: null, inOnIt: false })}
              disabled={disabled}
            />
            As themself
          </label>
          {previous && (
            <label className="qt-choice-label">
              <input
                type="radio"
                name={radioName}
                className="qt-radio"
                checked={choice.mode === 'previous_chat'}
                onChange={() => onChange({ mode: 'previous_chat', key: null, inOnIt: choice.inOnIt })}
                disabled={disabled}
              />
              <DisguisePortrait url={previous.portraitUrl} size={24} name={previous.name} />
              As before: {previous.name}
            </label>
          )}

          {loading ? (
            <p className="qt-text-xs">Rummaging through the dressing room…</p>
          ) : (
            shelves.map((shelf) => (
              <div key={shelf.key} role="group" aria-label={disguiseOriginLabel(shelf.origin) ?? shelf.origin.name}>
                <div className="qt-disguise-dialog-shelf-heading">{disguiseOriginLabel(shelf.origin) ?? shelf.origin.name}</div>
                {shelf.disguises.map((d) => {
                  const key = choiceKey(d)
                  const checked = choice.mode === 'chosen' && choice.key === key
                  return (
                    <label key={key} className="qt-disguise-choice">
                      <input
                        type="radio"
                        name={radioName}
                        className="qt-radio"
                        checked={checked}
                        onChange={() => onChange({ mode: 'chosen', key, inOnIt: choice.inOnIt })}
                        disabled={disabled}
                      />
                      <DisguisePortrait url={disguisePortraitUrl(d.imageFileId)} size={24} name={d.name} />
                      <span className="min-w-0 flex-1 truncate">{d.name}</span>
                    </label>
                  )
                })}
              </div>
            ))
          )}

          {chosen && <DisguisePreview disguise={chosen} />}

          {choice.mode !== 'none' && (
            <label htmlFor={inOnItId} className="qt-choice-label">
              <input
                id={inOnItId}
                type="checkbox"
                className="qt-checkbox"
                checked={choice.inOnIt}
                onChange={(e) => onChange({ ...choice, inOnIt: e.target.checked })}
                disabled={disabled}
              />
              The company knows who it is
            </label>
          )}
        </div>
      )}
    </div>
  )
}

export function DisguiseSelector({
  characters,
  onSelectionsChange,
  defaultModes,
  previousDisguises,
  disabled,
  projectId = null,
  chatId = null,
}: Readonly<DisguiseSelectorProps>) {
  // Every character's pool, read once each (shared with the Salon's dialog).
  const reach = useQueries({
    queries: characters.map((c) => ({
      ...reachableDisguisesQuery(c.id, { projectId, chatId }),
      select: (data: { disguises: ReachableDisguise[] }) => data.disguises,
    })),
  })

  // Only the rows the operator changed.
  const [changed, setChanged] = useState<Map<string, RowChoice>>(() => new Map())

  // The changed rows still in the cast, as selections. `useQueries` hands
  // back a new array every render, so what is reported is keyed by its text:
  // the parent hears of a change only when the selections themselves change.
  const selections: DisguiseSelection[] = []
  const live = new Set(characters.map((c) => c.id))
  for (const [characterId, choice] of changed) {
    if (!live.has(characterId)) continue
    const selection: DisguiseSelection = { characterId, mode: choice.mode }
    if (choice.mode === 'chosen') {
      const index = characters.findIndex((c) => c.id === characterId)
      const d = (reach[index]?.data ?? []).find((x) => choiceKey(x) === choice.key)
      if (!d) continue
      selection.disguise = { mountPointId: d.mountPointId, path: d.path }
    }
    if (choice.mode !== 'none' && choice.inOnIt) selection.inOnIt = 'everyone'
    selections.push(selection)
  }
  const selectionsKey = JSON.stringify(selections)
  useEffect(() => {
    onSelectionsChange(JSON.parse(selectionsKey) as DisguiseSelection[])
  }, [selectionsKey, onSelectionsChange])

  const rows = characters
    .map((character, index) => {
      const previous = previousDisguises?.[character.id] ?? null
      const query = reach[index]
      const disguises = (query?.data ?? []).filter((d) => !d.archivedAt)
      return { character, previous, disguises, loading: Boolean(query?.isLoading) }
    })
    // Hidden: no disguise within reach and none to arrive in as before.
    .filter((row) => row.previous || row.disguises.length > 0)

  // The choices as they stand (changed or the server's), checked as the room will check them.
  const choiceFor = (characterId: string, previous: unknown): RowChoice => {
    const serverMode = defaultModes?.[characterId] ?? 'none'
    const shownMode: DisguiseSelectionMode = serverMode === 'previous_chat' && !previous ? 'none' : serverMode
    return changed.get(characterId) ?? { mode: shownMode, key: null, inOnIt: false }
  }
  const clashes = arrivalClashes(
    characters.map((character, index) => {
      const choice = choiceFor(character.id, previousDisguises?.[character.id] ?? null)
      const chosen = choice.mode === 'chosen' ? (reach[index]?.data ?? []).find((d) => choiceKey(d) === choice.key) ?? null : null
      return { character, chosen }
    }),
  )

  if (rows.length === 0) return null

  return (
    <div className="space-y-2" data-testid="disguise-selector">
      <span className="mb-2 qt-label block">Arrives as</span>
      {rows.map(({ character, previous, disguises, loading }) => {
        const choice = choiceFor(character.id, previous)
        return (
          <CharacterDisguiseRow
            key={character.id}
            character={character}
            disguises={disguises}
            loading={loading}
            previous={previous}
            choice={choice}
            clash={clashes.get(character.id) ?? null}
            onChange={(next) =>
              setChanged((prev) => {
                const map = new Map(prev)
                map.set(character.id, next)
                return map
              })
            }
            disabled={disabled}
          />
        )
      })}
    </div>
  )
}

export default DisguiseSelector
