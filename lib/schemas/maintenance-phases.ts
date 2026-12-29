/**
 * The phases of a memory-maintenance job and the reasons one is asked for.
 *
 * Both the job's payload schema (`./job-payloads`) and the maintenance itself
 * (`lib/memory/maintenance/types.ts`, which re-exports everything here) go by
 * these lists. This module imports nothing, so a browser bundle can load it.
 *
 * @module schemas/maintenance-phases
 */

/** The phases, in the order they always run. */
export const MAINTENANCE_PHASES = ['fold-near-duplicates', 'consolidate', 'demote', 'retire', 'mirror'] as const

export type MaintenancePhase = (typeof MAINTENANCE_PHASES)[number]

/** Why a run was asked for (for the ledger and logs; exemption is per phase, `exemptPhases`). */
export const MAINTENANCE_REASONS = ['scheduled', 'watermark', 'manual'] as const

export type MaintenanceReason = (typeof MAINTENANCE_REASONS)[number]
