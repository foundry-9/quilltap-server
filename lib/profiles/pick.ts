/**
 * The one default pick for a list of profiles: which profile a picker shows,
 * or a flow runs on, before anyone has chosen.
 *
 * Three steps: the preferred id, when the list holds it and it is usable;
 * else the profile marked default, when it is usable; else the last resort —
 * the first usable profile (`'first'`) or nothing (`'none'`). Without a
 * `usable` predicate every profile is usable. A site with a further fallback
 * of its own (the first profile whatever it is, "as is") applies it to a
 * null answer.
 *
 * Pure and client-safe: it imports nothing. Design:
 * docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.9. The grep-test
 * `__tests__/unit/lib/profiles/default-pick-chokepoint.test.ts` keeps a
 * second spelling of "the default profile" out of `components/` and `app/`.
 *
 * @module profiles/pick
 */

export interface PickableProfile {
  id: string
  isDefault?: boolean | null
}

export interface PickProfileOptions<P> {
  /** The id to take first, when the list holds it and it is usable. */
  preferredId?: string | null
  /** Which profiles may be picked at all; every profile when omitted. */
  usable?: (profile: P) => boolean
  /** With no usable preferred or default profile: the first usable one, or none. */
  lastResort: 'first' | 'none'
}

/** The profile {@link pickProfileId} picks, or null. */
export function pickProfile<P extends PickableProfile>(
  profiles: readonly P[],
  options: PickProfileOptions<P>,
): P | null {
  const usable = options.usable ?? (() => true)
  if (options.preferredId) {
    const preferred = profiles.find((p) => p.id === options.preferredId)
    if (preferred && usable(preferred)) return preferred
  }
  const marked = profiles.find((p) => p.isDefault && usable(p))
  if (marked) return marked
  if (options.lastResort === 'first') return profiles.find((p) => usable(p)) ?? null
  return null
}

/** The id of the profile to start on: preferred, else default, else the last resort; or null. */
export function pickProfileId<P extends PickableProfile>(
  profiles: readonly P[],
  options: PickProfileOptions<P>,
): string | null {
  return pickProfile(profiles, options)?.id ?? null
}
