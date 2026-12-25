/**
 * Model capability: how strong a connection profile's model is, and the one
 * comparison of two profiles by strength.
 *
 * A profile's `modelClass` measures the model's size (context window and
 * output limit). It was also read as a quality rank, by fallback's stand-in
 * pick and by Auto-Configure's choice of analyst. Size and strength have come
 * apart: nearly every current model has a large window, so a small cheap
 * model and a maker's strongest share a class, and "the same class or better"
 * let the first stand in for the second (#776).
 *
 * `capability` is the strength, stated on the profile (by the operator, or
 * suggested by Auto-Configure). Both comparisons live here:
 *
 * - {@link standInRefusal}: whether one profile may stand in for another.
 * - {@link compareProfileStrength}: which of two profiles is the stronger.
 *
 * Pure: no logging, no I/O, safe for the client bundle.
 *
 * @module llm/model-capability
 */

import { getModelClass } from '@/lib/llm/model-classes'
import type { ConnectionProfile, ModelCapability } from '@/lib/schemas/profile.types'

/** One capability level, weakest first in {@link MODEL_CAPABILITIES}. */
export interface ModelCapabilityLevel {
  name: ModelCapability
  /** Display name */
  label: string
  /** 0 = weakest */
  rank: number
  /** One line for a form or a prompt: what kind of model this is */
  description: string
}

export const MODEL_CAPABILITIES: readonly ModelCapabilityLevel[] = [
  {
    name: 'light',
    label: 'Light',
    rank: 0,
    description: "a small, fast, inexpensive model: a maker's mini, nano, lite, flash or haiku line, or a small local model",
  },
  {
    name: 'workhorse',
    label: 'Workhorse',
    rank: 1,
    description: "a capable general-purpose model: a maker's middle line, or a large local model",
  },
  {
    name: 'flagship',
    label: 'Flagship',
    rank: 2,
    description: "a maker's strongest current line, built for the hardest reasoning and writing",
  },
] as const

/** Look up a capability level by its stored name. */
export function getModelCapability(name: string | null | undefined): ModelCapabilityLevel | undefined {
  if (!name) return undefined
  return MODEL_CAPABILITIES.find(level => level.name === name)
}

/** A sent or stored value that names a capability, else null. Total over junk. */
export function parseModelCapability(value: unknown): ModelCapability | null {
  if (typeof value !== 'string') return null
  return getModelCapability(value.trim().toLowerCase())?.name ?? null
}

/** The fields of a profile that a strength comparison reads. */
export type ProfileStrengthFields = Pick<ConnectionProfile, 'capability' | 'modelClass' | 'isCheap'>

/** The stated capability's rank, or -1 when none is stated. */
function capabilityRankOf(profile: ProfileStrengthFields): number {
  return getModelCapability(profile.capability)?.rank ?? -1
}

/** The class's place in the size order, or -1 when the profile has no class. */
function classRankOf(profile: ProfileStrengthFields): number {
  if (!profile.modelClass) return -1
  return getModelClass(profile.modelClass)?.quality ?? -1
}

/**
 * Where an unstated capability sorts: above Light, below Workhorse. An
 * unclassified model may be anything, so it is preferred to one known to be
 * light and passed over for one known to be stronger.
 */
const UNSTATED_CAPABILITY_SORT_RANK = 0.5

/**
 * Why `candidate` may not stand in for `failed`, or null when it may.
 *
 * 1. A candidate marked cheap never stands in for a profile that is not: the
 *    operator set it aside for small background work.
 * 2. With a capability stated on both, the candidate must be at least as
 *    capable. The class is not consulted.
 * 3. With a capability missing on either side, the class decides, as it did
 *    before capability existed: the candidate's must be the same or larger.
 *    A missing class is unknown, not smallest: unknown against unknown is a
 *    match (neither has been classified, and refusing would make the pick
 *    useless for profiles nobody filled in), and unknown against known is
 *    refused in both directions.
 */
export function standInRefusal(candidate: ProfileStrengthFields, failed: ProfileStrengthFields): string | null {
  if (candidate.isCheap && !failed.isCheap) {
    return 'marked cheap, and the failed profile is not'
  }

  const candidateCapability = capabilityRankOf(candidate)
  const failedCapability = capabilityRankOf(failed)
  if (candidateCapability !== -1 && failedCapability !== -1) {
    return candidateCapability >= failedCapability ? null : 'capability below the failed profile'
  }

  const candidateClass = classRankOf(candidate)
  const failedClass = classRankOf(failed)
  if (candidateClass === -1 && failedClass === -1) return null
  if (candidateClass === -1 || failedClass === -1) return 'model class unknown on one side, with no capability to compare'
  return candidateClass >= failedClass ? null : 'model class below the failed profile'
}

/**
 * Order two profiles, stronger first (a negative result puts `a` first):
 * the stated capability, then a profile not marked cheap before one that is,
 * then the larger class.
 */
export function compareProfileStrength(a: ProfileStrengthFields, b: ProfileStrengthFields): number {
  const sortRank = (p: ProfileStrengthFields) => {
    const rank = capabilityRankOf(p)
    return rank === -1 ? UNSTATED_CAPABILITY_SORT_RANK : rank
  }
  const capabilityDelta = sortRank(b) - sortRank(a)
  if (capabilityDelta !== 0) return capabilityDelta

  const cheapDelta = (a.isCheap ? 1 : 0) - (b.isCheap ? 1 : 0)
  if (cheapDelta !== 0) return cheapDelta

  return classRankOf(b) - classRankOf(a)
}
