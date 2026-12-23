/**
 * The rules of a Run Tool parameter chosen from a list: how long a list may be
 * before it is filtered, what a filter matches, and how options group under
 * their headings. Pure; both UIs' choice fields draw from it (5.0 port).
 *
 * @module lib/ui/salon/choice-list
 */

import type { ToolFieldChoice } from '@/lib/tools/operator-form/types'

/** A closed list this short is a select. */
export const SELECT_LIMIT = 12
export const COMPACT_SELECT_LIMIT = 60
/** Rows drawn at once; a longer list is narrowed with the filter. */
export const VISIBLE_LIMIT = 150
/** A list this short needs no filter box (unless a typed value is allowed). */
export const FILTER_FROM = 8

export const sameValue = (a: unknown, b: unknown): boolean => String(a) === String(b)

export function optionText(option: ToolFieldChoice): string {
  return option.detail ? `${option.label} — ${option.detail}` : option.label
}

export function matches(option: ToolFieldChoice, term: string): boolean {
  return `${option.label} ${option.detail ?? ''} ${option.group ?? ''} ${option.value}`.toLowerCase().includes(term)
}

/** The options in list order, gathered under their group headings (ungrouped ones first-come). */
export function groupOptions(options: readonly ToolFieldChoice[]): Array<{ group?: string; entries: Array<{ option: ToolFieldChoice; at: number }> }> {
  const out: Array<{ group?: string; entries: Array<{ option: ToolFieldChoice; at: number }> }> = []
  options.forEach((option, at) => {
    const last = out[out.length - 1]
    if (last && last.group === option.group) last.entries.push({ option, at })
    else out.push({ group: option.group, entries: [{ option, at }] })
  })
  return out
}
