/**
 * How a maintenance run reads: the phases' names, why a run was made, when,
 * and what it did in one line. Shared by React's ledger and report
 * (`components/tools/memory-maintenance-ledger.tsx`,
 * `components/memory/maintenance-report.tsx`) and the Angular app's ledger.
 *
 * Client-safe.
 *
 * @module lib/memory/maintenance/ledger-text
 */

import type { MaintenancePhase, MaintenanceReason, MaintenanceSummary } from './types'

export const PHASE_LABELS: Record<MaintenancePhase, string> = {
  'fold-near-duplicates': 'Fold near-duplicates',
  consolidate: 'Consolidate',
  demote: 'Demote over the cap',
  retire: 'Retire old archive notes',
  mirror: 'Refresh the Commonplace files',
}

/** One character's entry in the ledger (`GET /api/v1/memories?action=maintenance-status`). */
export interface LedgerStatus {
  characterId: string
  lastRun: Partial<Record<MaintenancePhase, { at: string; reason: MaintenanceReason }>>
  lastSummary: MaintenanceSummary | null
  lastDemotion: { at: string; demoted: number; excess: number; effective: boolean } | null
}

/** Why a run was made. */
export const REASON_TEXT: Record<MaintenanceReason, string> = {
  scheduled: 'daily round',
  watermark: 'nearing the cap',
  manual: 'by hand',
}

/** A run's time as the ledger shows it. */
export function when(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

/** One line on what the last run did, from its summary. */
export function summaryLine(summary: MaintenanceSummary): string {
  if (summary.skippedReason) return summary.skippedReason === 'archived' ? 'skipped: the character is archived' : 'skipped: character not found'
  const parts: string[] = []
  if (summary.fold) parts.push(`${summary.fold.folded} folded`)
  if (summary.consolidation) {
    const c = summary.consolidation
    parts.push(c.skippedReason ? `consolidation skipped (${c.skippedReason})` : `${c.digestsCreated + c.digestsUpdated} digests, ${c.membersSuperseded} superseded`)
  }
  if (summary.demote) parts.push(`${summary.demote.demoted} archived (${summary.demote.demotable}/${summary.demote.cap} counted)`)
  if (summary.retire) parts.push(`${summary.retire.retired} let go`)
  if (parts.length === 0) parts.push('nothing to do')
  return parts.join(' · ')
}
