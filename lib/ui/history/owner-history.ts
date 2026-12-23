/**
 * What the history card asks of a project's or a group's history, and how it
 * writes its dates. Shared by React's `useOwnerHistory` / `HistoryCard` and
 * the Angular app's.
 *
 * Client-safe.
 *
 * @module lib/ui/history/owner-history
 */

export type HistoryOwnerKind = 'project' | 'group'

export function ownerHistoryUrl(ownerKind: HistoryOwnerKind, ownerId: string, action: string): string {
  const base = ownerKind === 'project' ? '/api/v1/projects' : '/api/v1/groups'
  return `${base}/${ownerId}?action=${action}`
}

export interface HistoryPatch {
  start?: boolean
  sweepEnabled?: boolean
  sourceProjectIds?: string[]
  sweepFrom?: string
}

export type HistoryFilingOp = 'mark-reviewed' | 'delete' | 'clear' | 'accept' | 'discard'

/** A moment for a person; "never" when there was none. */
export function formatWhen(iso: string | null | undefined): string {
  if (!iso) return 'never'
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso
}

/** A moment as a date field holds it. */
export function dateInputValue(iso: string | null | undefined): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : ''
}
