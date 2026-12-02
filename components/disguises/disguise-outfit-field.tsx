'use client'

/**
 * A disguise's outfit — the wardrobe pieces that go on with it and come off
 * with it (D11). Each piece is a reference: an item's id when picked from the
 * wardrobe, or a title typed by hand; both are resolved in the wearer's own
 * reach at put-on, and one that cannot be found is skipped, never fatal.
 *
 * The picker offers the shelf's own wardrobe and Quilltap General's, the two a
 * wearer of this disguise can most surely reach. A reference that names an
 * item in either is shown by that item's title; anything else is shown as
 * typed.
 *
 * @module components/disguises/disguise-outfit-field
 */

import { useId, useMemo, useState } from 'react'
import { GENERAL_CONTAINER, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'
import { useWardrobeTier, type TierItem } from '@/lib/hooks/use-wardrobe-tier'
import { compareTitles } from '@/lib/utils/title-sort'

/** The most pieces one disguise's outfit may name (the schema's cap). */
export const DISGUISE_OUTFIT_MAX = 50

export interface DisguiseOutfitFieldProps {
  /** The shelf the disguise hangs on; its wardrobe is offered beside General's. */
  container: WardrobeContainer
  value: string[]
  onChange: (refs: string[]) => void
  disabled?: boolean
}

const fold = (term: string): string => term.trim().toLocaleLowerCase()

/** Append `ref` unless it is empty, already present (any case) or past the cap. */
export function addOutfitRef(refs: readonly string[], ref: string): string[] {
  const term = ref.trim()
  if (!term || refs.length >= DISGUISE_OUTFIT_MAX || refs.some((r) => fold(r) === fold(term))) return [...refs]
  return [...refs, term]
}

function liveSorted(items: TierItem[] | undefined): TierItem[] {
  return (items ?? []).filter((item) => !item.archivedAt).sort((a, b) => compareTitles(a.title, b.title))
}

export function DisguiseOutfitField({ container, value, onChange, disabled = false }: DisguiseOutfitFieldProps) {
  const fieldId = useId()
  const [typed, setTyped] = useState('')
  const isGeneral = container.scope === 'general'
  const own = useWardrobeTier(container)
  const general = useWardrobeTier(GENERAL_CONTAINER, { enabled: !isGeneral })

  const ownItems = useMemo(() => liveSorted(own.items), [own.items])
  const generalItems = useMemo(() => (isGeneral ? [] : liveSorted(general.items)), [isGeneral, general.items])
  const titleById = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of [...ownItems, ...generalItems]) map.set(item.id, item.title)
    return map
  }, [ownItems, generalItems])

  const add = (ref: string) => onChange(addOutfitRef(value, ref))
  const removeAt = (index: number) => onChange(value.filter((_, i) => i !== index))
  const addTyped = () => {
    add(typed)
    setTyped('')
  }
  const full = value.length >= DISGUISE_OUTFIT_MAX
  const chosen = new Set(value)

  return (
    <div className="space-y-1">
      <span id={`${fieldId}-label`} className="text-sm qt-text block">Outfit (optional)</span>
      <p className="qt-text-xs qt-text-secondary">
        Pieces from the wardrobe that go on with the disguise and come off with it. Each is looked for in the
        wearer&rsquo;s own reach when the disguise is put on; one that cannot be found is quietly left on the hanger.
      </p>
      {value.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1" aria-labelledby={`${fieldId}-label`}>
          {value.map((ref, index) => {
            const label = titleById.get(ref) ?? ref
            return (
              <li key={`${ref}-${index}`} className="qt-badge qt-badge-secondary inline-flex items-center gap-1">
                <span>{label}</span>
                <button
                  type="button"
                  className="qt-button-ghost qt-button-sm leading-none px-1"
                  aria-label={`Remove ${label} from the outfit`}
                  title={`Remove ${label} from the outfit`}
                  disabled={disabled}
                  onClick={() => removeAt(index)}
                >
                  ×
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="qt-select qt-select-sm flex-1 min-w-[10rem]"
          aria-label="Add a piece from the wardrobe"
          value=""
          disabled={disabled || full}
          onChange={(e) => {
            if (e.target.value) add(e.target.value)
          }}
        >
          <option value="">Add from the wardrobe…</option>
          {ownItems.length > 0 && (
            <optgroup label={isGeneral ? 'Quilltap General' : 'This shelf'}>
              {ownItems.map((item) => (
                <option key={item.id} value={item.id} disabled={chosen.has(item.id)}>{item.title}</option>
              ))}
            </optgroup>
          )}
          {generalItems.length > 0 && (
            <optgroup label="Quilltap General">
              {generalItems.map((item) => (
                <option key={item.id} value={item.id} disabled={chosen.has(item.id)}>{item.title}</option>
              ))}
            </optgroup>
          )}
        </select>
        <input
          type="text"
          className="qt-input qt-input-sm flex-1 min-w-[10rem]"
          aria-label="Or type a piece's title"
          placeholder="Or type a title — Evening dress"
          value={typed}
          maxLength={200}
          disabled={disabled || full}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addTyped()
            }
          }}
        />
        <button
          type="button"
          className="qt-button-secondary qt-button-sm"
          disabled={disabled || full || !typed.trim()}
          onClick={addTyped}
        >
          Add
        </button>
      </div>
    </div>
  )
}
