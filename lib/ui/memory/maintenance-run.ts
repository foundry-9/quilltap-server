/**
 * The words of a maintenance run asked for by hand: what each phase does, and
 * why one did not run.
 *
 * Client-safe.
 *
 * @module lib/ui/memory/maintenance-run
 */

import type { ConsolidationClusterReport, ConsolidationReport } from '@/lib/memory/consolidation.types'
import {
  MAINTENANCE_PHASES,
  type MaintenancePhase,
  type MaintenanceReport,
  type PhaseSkipReason,
} from '@/lib/memory/maintenance/types'

/** The phases a person picks; the mirror follows consolidation on its own. */
export const PICKABLE_PHASES = MAINTENANCE_PHASES.filter((p): p is Exclude<MaintenancePhase, 'mirror'> => p !== 'mirror')

export const PHASE_HINTS: Record<Exclude<MaintenancePhase, 'mirror'>, string> = {
  'fold-near-duplicates': 'Fold notes that say the same thing about the same occasion into the sturdiest of them. No model is consulted.',
  consolidate: 'Ask a model to fold clusters of related notes into digests; the originals go to the archive. Costs model calls.',
  demote: 'Send the least protected notes to the archive while a character holds more than the cap.',
  retire: 'Let go of superseded archive notes older than the retention window (when one is set).',
}

export const SKIP_TEXT: Record<PhaseSkipReason, string> = {
  'not-requested': 'not asked for',
  'maintenance-disabled': 'automatic maintenance is off',
  'consolidation-disabled': 'consolidation is off',
  'phase-disabled': 'switched off above',
  'no-retention-window': 'no archive retention window is set',
  'nothing-touched': 'nothing changed that it mirrors',
}

export const REPORT_SKIP_TEXT: Record<NonNullable<MaintenanceReport['skippedReason']>, string> = {
  'character-not-found': 'The character could not be found.',
  archived: 'The character rests in the archive; nothing was done.',
}

export const CONSOLIDATION_SKIP_TEXT: Record<NonNullable<ConsolidationReport['skippedReason']>, string> = {
  'no-llm': 'No model is available to do the consolidating. Name a connection profile, or configure the cheap LLM.',
  'setting-damaged': 'The saved Cheap LLM or Concierge settings are damaged, so no model was trusted with the consolidating. In Settings, open Cheap LLM Settings under Connections and the Concierge’s cards under Moderation, change any one setting on each to save the rest, and try again.',
}

/** Whom a cluster of notes is about. */
export function bucketLabel(cluster: ConsolidationClusterReport): string {
  switch (cluster.bucket.kind) {
    case 'self':
      return 'About themselves'
    case 'other':
      return `About ${cluster.bucket.subjectName}`
    default:
      return 'About no one in particular'
  }
}
