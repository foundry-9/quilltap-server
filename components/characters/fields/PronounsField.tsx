'use client'

/**
 * The pronoun picker: a select over the standard sets
 * (`lib/characters/pronoun-presets.ts`), *Not set*, and *Custom*, which opens
 * three free fields. Shared by a character's Facts block and the disguise
 * editor, so a pronoun is chosen one way wherever it is chosen.
 *
 * Presentational: a {@link ValueBinding} says what it shows and what to call
 * when it changes. A preset commits at once; custom parts commit as each is
 * left (blur or Enter).
 *
 * @module components/characters/fields/PronounsField
 */

import type { KeyboardEvent } from 'react'
import { STANDARD_PRONOUNS } from '@/lib/characters/pronoun-presets'
import type { Pronouns, ValueBinding } from './types'

const PRONOUN_PRESETS = [
  { label: 'Not set', value: null },
  ...STANDARD_PRONOUNS,
  { label: 'Custom', value: 'custom' as const },
] as const

/** The picker label for a set of pronouns: a preset's, *Not set* or *Custom*. */
export function pronounPresetLabel(pronouns: Pronouns | null): string {
  if (!pronouns) return 'Not set'
  for (const preset of PRONOUN_PRESETS) {
    if (
      preset.value &&
      preset.value !== 'custom' &&
      preset.value.subject === pronouns.subject &&
      preset.value.object === pronouns.object &&
      preset.value.possessive === pronouns.possessive
    ) {
      return preset.label
    }
  }
  return 'Custom'
}

export interface PronounsFieldProps {
  /** Base id; the select is `${id}`, the custom parts `${id}-subject` and so on. */
  id: string
  pronouns: ValueBinding<Pronouns | null>
  /** The helper line under the label. */
  description: string
  disabled?: boolean
}

export function PronounsField({ id, pronouns, description, disabled = false }: PronounsFieldProps) {
  const value = pronouns.value
  const isCustom = value !== null && pronounPresetLabel(value) === 'Custom'
  const commitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      pronouns.onCommit?.()
    }
  }

  return (
    <div>
      <label htmlFor={id} className="block qt-text-label mb-1">
        Pronouns
      </label>
      <p className="text-xs qt-text-secondary mb-2">{description}</p>
      <select
        id={id}
        value={pronounPresetLabel(value)}
        disabled={disabled}
        onChange={(e) => {
          const selected = PRONOUN_PRESETS.find((p) => p.label === e.target.value)
          if (!selected) return
          if (selected.value === null) {
            pronouns.onChange(null)
            pronouns.onCommit?.()
          } else if (selected.value === 'custom') {
            // Custom parts are committed as each one is left.
            pronouns.onChange(value || { subject: '', object: '', possessive: '' })
          } else {
            pronouns.onChange({ ...selected.value })
            pronouns.onCommit?.()
          }
        }}
        className="qt-select"
      >
        {PRONOUN_PRESETS.map((preset) => (
          <option key={preset.label} value={preset.label}>
            {preset.label}
          </option>
        ))}
      </select>
      {value && isCustom && (
        <div className="mt-2 grid grid-cols-3 gap-2">
          {(['subject', 'object', 'possessive'] as const).map((part, i) => (
            <div key={part}>
              <label htmlFor={`${id}-${part}`} className="block text-xs qt-text-secondary mb-1">
                {part[0].toUpperCase() + part.slice(1)}
              </label>
              <input
                id={`${id}-${part}`}
                type="text"
                value={value[part]}
                disabled={disabled}
                onChange={(e) => pronouns.onChange({ ...value, [part]: e.target.value })}
                onBlur={() => pronouns.onCommit?.()}
                onKeyDown={commitOnEnter}
                placeholder={['e.g., they', 'e.g., them', 'e.g., their'][i]}
                className="qt-input"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
