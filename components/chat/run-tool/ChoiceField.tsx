'use client'

/**
 * ChoiceField — a Run Tool parameter chosen from a list rather than typed.
 *
 * A short closed list of one choice is a native select. Anything else — a
 * long list, several choices, or a field that also takes a value typed by
 * hand — is a filter box over a scrolling list of radio buttons (one choice)
 * or checkboxes (several), which keeps the keyboard behaviour of the native
 * controls. Where the field allows it, what was typed in the filter box is
 * offered as a choice of its own ("Use …").
 *
 * The choices come from the server (`ToolFieldChoices`); this component only
 * draws them.
 *
 * @module components/chat/run-tool/ChoiceField
 */

import { useMemo, useState } from 'react'
import type { ToolFieldChoice, ToolFieldChoices } from '@/lib/tools/operator-form/types'

export interface ChoiceFieldProps {
  /** Unique within the page; the control's id (a `<label htmlFor>` may point at it). */
  id: string
  /** The field's name, for the group and the filter box. */
  label: string
  choices: ToolFieldChoices
  /** Several may be chosen; the value is then an array. */
  multiple?: boolean
  value: unknown
  /** The new value (`undefined` when cleared), and the choice picked when it was one from the list. */
  onChange: (value: unknown, picked?: ToolFieldChoice) => void
  /** Offer "none" (an optional single choice). */
  clearable?: boolean
  /** Inside a row of a list: keep it to one line where the list allows. */
  compact?: boolean
  /** At most this many may be chosen (`multiple`). */
  maxItems?: number
}

/** A closed list this short is a select. */
const SELECT_LIMIT = 12
const COMPACT_SELECT_LIMIT = 60
/** Rows drawn at once; a longer list is narrowed with the filter. */
const VISIBLE_LIMIT = 150
/** A list this short needs no filter box (unless a typed value is allowed). */
const FILTER_FROM = 8

const sameValue = (a: unknown, b: unknown): boolean => String(a) === String(b)

function optionText(option: ToolFieldChoice): string {
  return option.detail ? `${option.label} — ${option.detail}` : option.label
}

function matches(option: ToolFieldChoice, term: string): boolean {
  return `${option.label} ${option.detail ?? ''} ${option.group ?? ''} ${option.value}`.toLowerCase().includes(term)
}

export function ChoiceField({
  id,
  label,
  choices,
  multiple = false,
  value,
  onChange,
  clearable = false,
  compact = false,
  maxItems,
}: ChoiceFieldProps) {
  const { options, allowCustom } = choices
  const [filter, setFilter] = useState('')
  const term = filter.trim().toLowerCase()

  const selected = useMemo<unknown[]>(() => {
    if (multiple) return Array.isArray(value) ? value : []
    return value === undefined || value === null || value === '' ? [] : [value]
  }, [multiple, value])
  const isSelected = (v: unknown): boolean => selected.some((s) => sameValue(s, v))

  // What is chosen but not on the list: a value typed by hand (or one the list no longer holds).
  const offList = useMemo(
    () => selected.filter((s) => !options.some((o) => sameValue(o.value, s))),
    [selected, options],
  )

  const filtered = useMemo(() => (term ? options.filter((o) => matches(o, term)) : options), [options, term])
  const visible = filtered.slice(0, VISIBLE_LIMIT)

  const typed = filter.trim()
  const offerTyped =
    allowCustom &&
    typed.length > 0 &&
    !options.some((o) => sameValue(o.value, typed) || o.label.toLowerCase() === typed.toLowerCase()) &&
    !isSelected(typed)

  const full = multiple && maxItems !== undefined && selected.length >= maxItems

  const choose = (v: unknown, picked?: ToolFieldChoice): void => {
    if (!multiple) {
      onChange(v, picked)
      return
    }
    const next = isSelected(v) ? selected.filter((s) => !sameValue(s, v)) : [...selected, v]
    onChange(next.length > 0 ? next : undefined, picked)
  }

  const note = choices.truncated
    ? `Only the first ${options.length} are listed.${allowCustom ? ' Type a value to use one that is not shown.' : ''}`
    : null

  // ---- a short closed list of one choice: a select -------------------------
  const selectLimit = compact ? COMPACT_SELECT_LIMIT : SELECT_LIMIT
  const pictured = options.some((o) => !!o.thumbnail)
  if (!multiple && !allowCustom && !pictured && options.length > 0 && options.length <= selectLimit && offList.length === 0) {
    const index = options.findIndex((o) => isSelected(o.value))
    const groups = groupOptions(options)
    return (
      <>
        <select
          id={id}
          aria-label={compact ? label : undefined}
          className={`qt-select w-full text-sm${compact ? ' qt-select-sm' : ''}`}
          value={index >= 0 ? String(index) : ''}
          onChange={(e) => {
            if (e.target.value === '') onChange(undefined)
            else onChange(options[Number(e.target.value)].value, options[Number(e.target.value)])
          }}
        >
          <option value="">{clearable ? '— none —' : 'Choose…'}</option>
          {groups.map(({ group, entries }) =>
            group ? (
              <optgroup key={group} label={group}>
                {entries.map(({ option, at }) => (
                  <option key={at} value={String(at)}>{optionText(option)}</option>
                ))}
              </optgroup>
            ) : (
              entries.map(({ option, at }) => (
                <option key={at} value={String(at)}>{optionText(option)}</option>
              ))
            ),
          )}
        </select>
        {note && <p className="qt-text-xs qt-text-secondary mt-1">{note}</p>}
      </>
    )
  }

  // ---- everything else: a filter over a list -------------------------------
  const showFilter = allowCustom || options.length >= FILTER_FROM
  const inputType = multiple ? 'checkbox' : 'radio'
  const inputClass = multiple ? 'qt-checkbox mt-0.5 shrink-0' : 'qt-radio mt-0.5 shrink-0'
  const rowClass = 'flex items-start gap-2 px-2 py-1 rounded cursor-pointer hover:qt-bg-muted text-sm'
  const nothingListed = options.length === 0 && offList.length === 0

  return (
    <div className="space-y-1">
      {showFilter && (
        <input
          id={id}
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            // Enter takes what was typed (or the one match) rather than submitting anything.
            if (e.key !== 'Enter') return
            e.preventDefault()
            if (filtered.length === 1 && !isSelected(filtered[0].value)) {
              if (!full) choose(filtered[0].value, filtered[0])
              setFilter('')
            } else if (offerTyped && !full) {
              choose(typed)
              setFilter('')
            }
          }}
          placeholder={
            allowCustom
              ? options.length > 0
                ? 'Filter the list, or type a value of your own…'
                : 'Type a value…'
              : 'Filter the list…'
          }
          aria-label={options.length > 0 ? `Filter ${label}` : label}
          className="qt-input qt-input-sm w-full text-sm"
          autoComplete="off"
        />
      )}

      {nothingListed && !offerTyped ? (
        <p className="qt-text-xs qt-text-secondary italic px-1">{choices.emptyNote ?? 'There is nothing to choose from.'}</p>
      ) : (
        <div
          id={showFilter ? undefined : id}
          role={multiple ? 'group' : 'radiogroup'}
          aria-label={label}
          className={`${compact ? 'max-h-32' : 'max-h-48'} overflow-y-auto rounded border qt-border-default p-1`}
          data-testid={`choice-list-${id}`}
        >
          {clearable && !multiple && (
            <label className={rowClass}>
              <input
                type="radio"
                name={`${id}-choice`}
                className={inputClass}
                checked={selected.length === 0}
                onChange={() => onChange(undefined)}
              />
              <span className="qt-text-secondary">— none —</span>
            </label>
          )}

          {offList.map((v) => (
            <label key={`off-${String(v)}`} className={rowClass}>
              <input
                type={inputType}
                name={`${id}-choice`}
                className={inputClass}
                checked
                onChange={() => {
                  if (multiple) choose(v)
                }}
              />
              <span className="min-w-0 break-words">
                {String(v)} <span className="qt-text-xs qt-text-secondary">(typed)</span>
              </span>
            </label>
          ))}

          {offerTyped && (
            <label className={rowClass}>
              <input
                type={inputType}
                name={`${id}-choice`}
                className={inputClass}
                checked={false}
                disabled={full}
                onChange={() => {
                  choose(typed)
                  setFilter('')
                }}
              />
              <span className="min-w-0 break-words">
                Use <span className="font-medium">“{typed}”</span>
              </span>
            </label>
          )}

          {visible.map((option, i) => {
            // A heading where the group changes from the row above.
            const header = option.group !== visible[i - 1]?.group ? option.group : undefined
            const checked = isSelected(option.value)
            return (
              <div key={`${String(option.value)}-${i}`}>
                {header && <div className="qt-text-xs qt-text-secondary font-semibold px-2 pt-1.5 pb-0.5">{header}</div>}
                <label className={rowClass}>
                  <input
                    type={inputType}
                    name={`${id}-choice`}
                    className={inputClass}
                    checked={checked}
                    disabled={full && !checked}
                    onChange={() => choose(option.value, option)}
                  />
                  {option.thumbnail && (
                    <img src={option.thumbnail} alt="" loading="lazy" className="w-10 h-10 rounded object-cover shrink-0" />
                  )}
                  <span className="min-w-0">
                    <span className="block qt-text break-words">{option.label}</span>
                    {option.detail && <span className="block qt-text-xs qt-text-secondary break-words">{option.detail}</span>}
                  </span>
                </label>
              </div>
            )
          })}

          {filtered.length === 0 && options.length > 0 && !offerTyped && (
            <p className="qt-text-xs qt-text-secondary italic px-2 py-1">Nothing on the list matches.</p>
          )}
          {filtered.length > visible.length && (
            <p className="qt-text-xs qt-text-secondary italic px-2 py-1">
              {filtered.length - visible.length} more — type in the filter to narrow the list.
            </p>
          )}
        </div>
      )}

      {multiple && selected.length > 0 && (
        <p className="qt-text-xs qt-text-secondary px-1">
          {selected.length} chosen{maxItems !== undefined ? ` (at most ${maxItems})` : ''}
        </p>
      )}
      {note && <p className="qt-text-xs qt-text-secondary px-1">{note}</p>}
    </div>
  )
}

/** The options in list order, gathered under their group headings (ungrouped ones first-come). */
function groupOptions(options: readonly ToolFieldChoice[]): Array<{ group?: string; entries: Array<{ option: ToolFieldChoice; at: number }> }> {
  const out: Array<{ group?: string; entries: Array<{ option: ToolFieldChoice; at: number }> }> = []
  options.forEach((option, at) => {
    const last = out[out.length - 1]
    if (last && last.group === option.group) last.entries.push({ option, at })
    else out.push({ group: option.group, entries: [{ option, at }] })
  })
  return out
}
