/**
 * Model Classes
 *
 * Pure constant data defining LLM size tiers, and the rules for deriving a
 * class from a model's limits and for recording where a profile's class came
 * from. A class describes a context window and an output limit. It measures
 * SIZE, not how capable a model is: that is the profile's `capability`
 * (`lib/llm/model-capability.ts`), which is what fallback compares (#776).
 * Connection profiles can optionally reference a model class by name.
 *
 * @module llm/model-classes
 */

import type { ModelClassSource } from '@/lib/schemas/profile.types'

/**
 * A model class defines capability tiers for LLM connection profiles.
 */
export interface ModelClass {
  /** Unique identifier / display name */
  name: string
  /** Single-letter tier designation (A = smallest, E = largest) */
  tier: string
  /** Maximum context window size in tokens */
  maxContext: number
  /** Maximum output/completion size in tokens */
  maxOutput: number
  /** Capability tags for categorization and filtering */
  tags: readonly string[]
  /**
   * Position in the size order (0 = smallest). The name is historical: it
   * ranks windows, not ability. Read as a rank only where a profile's
   * `capability` is not stated.
   */
  quality: number
}

/**
 * Built-in model classes defining standard LLM capability tiers.
 *
 * - Compact (A): Small/local models with limited context
 * - Standard (B): Mid-range models suitable for general use
 * - Extended (C): Large-context models for creative and reasoning tasks
 * - Expansive (D): Models between the 200,000-token and million-token classes
 * - Deep (E): Maximum-context models for the most demanding workloads
 *
 * A profile stores the class's name, never its letter or its quality, so a
 * class may be added between two others without touching stored profiles.
 * Expansive was added in 4.21 because nearly every current model has more
 * than 200,000 tokens of context and landed in Deep, which left the fallback
 * tier pick ("the same class or better") with nothing to tell models apart.
 */
export const MODEL_CLASSES: readonly ModelClass[] = [
  {
    name: 'Compact',
    tier: 'A',
    maxContext: 32000,
    maxOutput: 4000,
    tags: ['SMALL', 'CHEAP', 'LOCAL'],
    quality: 0,
  },
  {
    name: 'Standard',
    tier: 'B',
    maxContext: 128000,
    maxOutput: 16000,
    tags: ['BUDGET'],
    quality: 1,
  },
  {
    name: 'Extended',
    tier: 'C',
    maxContext: 200000,
    maxOutput: 128000,
    tags: ['CREATIVE', 'THINKING'],
    quality: 2,
  },
  {
    name: 'Expansive',
    tier: 'D',
    maxContext: 400000,
    maxOutput: 128000,
    tags: ['LONGFORM'],
    quality: 3,
  },
  {
    name: 'Deep',
    tier: 'E',
    maxContext: 1000000,
    maxOutput: 128000,
    tags: ['MAX'],
    quality: 4,
  },
] as const

/**
 * Valid model class names for validation
 */
export const MODEL_CLASS_NAMES: readonly string[] = MODEL_CLASSES.map(mc => mc.name)

/**
 * Look up a model class by name
 *
 * @param name The model class name (e.g., 'Compact', 'Standard')
 * @returns The matching ModelClass or undefined
 */
export function getModelClass(name: string): ModelClass | undefined {
  return MODEL_CLASSES.find(mc => mc.name === name)
}

/**
 * Check whether a string is a valid model class name
 *
 * @param name The string to validate
 * @returns true if name matches a known model class
 */
export function isValidModelClassName(name: string): boolean {
  return MODEL_CLASS_NAMES.includes(name)
}

/** The limits a class is derived from: a context window and an output limit. */
type ClassLimits = Pick<ModelClass, 'name' | 'maxContext' | 'maxOutput'>

function deriveFrom(table: readonly ClassLimits[], maxContext: number, maxTokens: number): string {
  const fit = table.find(mc => maxContext <= mc.maxContext && maxTokens <= mc.maxOutput)
  return (fit ?? table[table.length - 1]).name
}

/**
 * The model class whose limits fit: the smallest tier holding both the
 * context window and the output limit, rounding up; the largest tier when
 * nothing holds them.
 */
export function deriveModelClass(maxContext: number, maxTokens: number): string {
  const ordered = [...MODEL_CLASSES].sort((a, b) => a.quality - b.quality)
  return deriveFrom(ordered, maxContext, maxTokens)
}

/**
 * The class table as it stood before 4.21 added Expansive, smallest first.
 * Frozen: it exists to recognize a class that Auto-Configure derived under
 * the old table, and must never follow `MODEL_CLASSES`.
 */
const PRE_EXPANSIVE_CLASS_LIMITS: readonly ClassLimits[] = [
  { name: 'Compact', maxContext: 32000, maxOutput: 4000 },
  { name: 'Standard', maxContext: 128000, maxOutput: 16000 },
  { name: 'Extended', maxContext: 200000, maxOutput: 128000 },
  { name: 'Deep', maxContext: 1000000, maxOutput: 128000 },
]

/** A stored class with the limits stored beside it, as far as they are known. */
export interface StoredModelClass {
  modelClass: string | null | undefined
  maxContext: number | null | undefined
  maxTokens: number | null | undefined
}

/**
 * Judge a class that has no record of where it came from (a row or an archive
 * older than `modelClassSource`, 4.21).
 *
 * Nothing recorded whether such a class was derived or picked by hand, so the
 * limits stored beside it are the evidence: a class equal to what the table
 * (the one before Expansive, or today's) derives from those limits was
 * derived, and is re-derived under today's table; any other class was picked
 * by hand and is kept. With no class there is nothing to record, and with a
 * limit missing nothing can be told: the class is kept and its source stays
 * unknown (`null`).
 */
export function judgeUnsourcedModelClass(
  stored: StoredModelClass
): { modelClass: string | null; modelClassSource: ModelClassSource | null } {
  const modelClass = stored.modelClass ?? null
  if (!modelClass) return { modelClass: null, modelClassSource: null }

  const { maxContext, maxTokens } = stored
  const known = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0
  if (!known(maxContext) || !known(maxTokens)) return { modelClass, modelClassSource: null }

  const current = deriveModelClass(maxContext, maxTokens)
  if (modelClass === current || modelClass === deriveFrom(PRE_EXPANSIVE_CLASS_LIMITS, maxContext, maxTokens)) {
    return { modelClass: current, modelClassSource: 'derived' }
  }
  return { modelClass, modelClassSource: 'chosen' }
}

/**
 * The `modelClassSource` to write with a create or an update, so no caller
 * decides it by hand.
 *
 * - No class after the write: no source.
 * - A source sent with the write is taken as sent (the form says `derived`
 *   when Auto-Configure set the class and the operator left it alone).
 * - A class that changes with no source sent was picked by the caller:
 *   `chosen`.
 * - Otherwise the stored source stands (`undefined`: write nothing).
 *
 * @param patch    the fields being written; a key that is absent is not written
 * @param existing the stored row, or null on create
 */
export function settleModelClassSource(
  patch: { modelClass?: string | null; modelClassSource?: ModelClassSource | null },
  existing: { modelClass?: string | null } | null
): ModelClassSource | null | undefined {
  const classSent = patch.modelClass !== undefined
  const classAfter = classSent ? patch.modelClass : existing?.modelClass
  if (!classAfter) {
    // Clearing the class clears its source; with nothing stored there is nothing to clear.
    return classSent || patch.modelClassSource !== undefined || !existing ? null : undefined
  }
  if (patch.modelClassSource) return patch.modelClassSource
  if (classSent && classAfter !== (existing?.modelClass ?? null)) return 'chosen'
  // An explicit null with the class unchanged leaves the stored source alone.
  return existing ? undefined : null
}
