/**
 * One typed read of every memory knob (memory refactor §3.1).
 *
 * Every memory setting lives in `instance_settings` — `memoryRecall`,
 * `memoryConsolidation`, `memoryExtractionMode`, `memoryExtractionLimits` and
 * `memoryMaintenance` — and is read here, in one call, with its defaults from
 * the schemas. `capFor` is the one per-character cap resolver (override →
 * `perCharacterCap` → the schema default); nothing else resolves a cap.
 *
 * Server-only (it reads the database). Client code takes its defaults from
 * `settings-defaults.ts`.
 *
 * @module memory/settings
 */

import {
  MODEL_ROUTE_PREFERENCES,
  getInstanceSettings,
  getMemoryConsolidationSettings,
  getMemoryExtractionLimits,
  getMemoryExtractionModeSettings,
  getMemoryMaintenanceSettings,
  getMemoryRecallSettings,
  type InstanceSettings,
} from '@/lib/instance-settings'
import type {
  MemoryConsolidationSettings,
  MemoryExtractionLimits,
  MemoryExtractionModeSettings,
  MemoryMaintenanceSettings,
  MemoryRecallSettings,
} from '@/lib/schemas/settings.types'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { logger } from '@/lib/logger'
import { ADMISSION_THRESHOLDS, ADMISSION_THRESHOLDS_TFIDF, MEMORY_SETTING_DEFAULTS, type AdmissionThresholds } from './settings-defaults'
import { DEFAULT_RECALL_TUNING } from './recall/tags'
import type { ResolvedRecallTuning } from './recall/tuning'
import { DEFAULT_MIN_COSINE_NEURAL, DEFAULT_MIN_COSINE_TFIDF } from './scoring'

export {
  ADMISSION_THRESHOLDS,
  ADMISSION_THRESHOLDS_TFIDF,
  admissionThresholdsForProvider,
  MEMORY_SETTING_DEFAULTS,
  MEMORY_CAP_BOUNDS,
} from './settings-defaults'

export interface MemorySettings {
  extraction: { limits: MemoryExtractionLimits; mode: MemoryExtractionModeSettings }
  /** Neural-embedding admission thresholds. */
  admission: AdmissionThresholds
  /** Built-in (TF-IDF) admission thresholds; pick with `admissionThresholdsForProvider`. */
  admissionTfidf: AdmissionThresholds
  recall: MemoryRecallSettings & {
    tuning: ResolvedRecallTuning
    minCosine: { neural: number; tfidf: number }
  }
  maintenance: ResolvedMemoryMaintenance & {
    consolidation: MemoryConsolidationSettings
    coldRetentionDays: number | null
  }
}

/**
 * The cap for one character under `settings`: the per-character override when
 * there is one, else the global cap, else the schema default.
 */
export function resolveMemoryCap(
  settings: Pick<MemoryMaintenanceSettings, 'perCharacterCap' | 'perCharacterCapOverrides'> | null | undefined,
  characterId: string,
): number {
  return (
    settings?.perCharacterCapOverrides?.[characterId] ??
    settings?.perCharacterCap ??
    MEMORY_SETTING_DEFAULTS.maintenance.perCharacterCap
  )
}

/** The maintenance settings with the one cap resolver attached. */
export type ResolvedMemoryMaintenance = MemoryMaintenanceSettings & {
  /** The cap for one character: its override, else `perCharacterCap`. */
  capFor(characterId: string): number
}

function withCapFor(maintenance: MemoryMaintenanceSettings): ResolvedMemoryMaintenance {
  return { ...maintenance, capFor: (characterId: string) => resolveMemoryCap(maintenance, characterId) }
}

/** Where each of {@link MODEL_ROUTE_PREFERENCES} is mended. */
const MODEL_ROUTE_CARDS: Readonly<Record<string, { what: string; where: string } | undefined>> = {
  cheapLLMSettings: { what: 'Cheap LLM', where: 'the Cheap LLM Settings card under Connections' },
  conciergeSettings: { what: 'Concierge', where: 'the Concierge’s cards under Moderation' },
}

/**
 * What to tell a person whose rebuild of memories {@link readExtractionSettings}
 * refused over a damaged setting, or null when `error` is something else.
 */
export function damagedMemorySettingRefusal(error: unknown): string | null {
  if (!(error instanceof InvalidSettingError)) return null
  const card = MODEL_ROUTE_CARDS[error.key]
  if (card) {
    return `The saved ${card.what} settings are damaged, so Quilltap cannot tell which model may read this conversation again, and no memories were removed. `
      + `Open ${card.where} in Settings, change any one of its settings to save the rest, look the others over, and try again.`
  }
  return 'A saved memory setting is damaged, so nothing could write these memories again, and none were removed. '
    + 'Open the memory cards under Context & Memory in Settings, save the one that says so, and try again.'
}

/**
 * Every memory knob, typed, with defaults filled. The memory settings are
 * instance-wide.
 *
 * @throws when any of the five documents cannot be read or is damaged: what is
 *   folded, archived and deleted goes by them, so none stands on a default
 */
export async function resolveMemorySettings(): Promise<MemorySettings> {
  const [limits, mode, recall, consolidation, maintenance] = await Promise.all([
    getMemoryExtractionLimits(),
    getMemoryExtractionModeSettings(),
    getMemoryRecallSettings(),
    getMemoryConsolidationSettings(),
    getMemoryMaintenanceSettings(),
  ])
  logger.debug('[MemorySettings] Resolved memory settings', {
    maintenanceEnabled: maintenance.enabled,
    perCharacterCap: maintenance.perCharacterCap,
    capOverrides: Object.keys(maintenance.perCharacterCapOverrides).length,
    consolidationEnabled: consolidation.enabled,
    otherPass: mode.otherPass,
  })
  return {
    extraction: { limits, mode },
    admission: ADMISSION_THRESHOLDS,
    admissionTfidf: ADMISSION_THRESHOLDS_TFIDF,
    recall: {
      ...recall,
      tuning: DEFAULT_RECALL_TUNING,
      minCosine: { neural: DEFAULT_MIN_COSINE_NEURAL, tfidf: DEFAULT_MIN_COSINE_TFIDF },
    },
    maintenance: {
      ...withCapFor(maintenance),
      consolidation,
      coldRetentionDays: consolidation.coldRetentionDays,
    },
  }
}

/** What an extraction job goes by. */
export interface ExtractionSettings {
  memory: MemorySettings
  /** The preferences, with the ones that choose the model known to be sound. */
  preferences: InstanceSettings
}

/**
 * The settings every extraction job reads before its first call. Whatever
 * removes memories for a job to write again makes this read first, so that
 * nothing is removed while the job could not run.
 *
 * @throws RepositoryReadError when any of them cannot be read
 * @throws InvalidSettingError when a memory setting, the background model's or
 *   the Concierge's is damaged ({@link damagedMemorySettingRefusal} words it)
 */
export async function readExtractionSettings(): Promise<ExtractionSettings> {
  const [memory, preferences] = await Promise.all([
    resolveMemorySettings(),
    getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES }),
  ])
  return { memory, preferences }
}
