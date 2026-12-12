/**
 * The names a profile of one kind may not take: every other profile's, as
 * `normalizeProfileName` folds them (trimmed, ignoring capitals), the rule the
 * server's 409 applies. The profile being edited keeps its own name. Pure and
 * client-safe.
 *
 * @module components/profiles/taken-names
 */

import { normalizeProfileName } from '@/lib/profiles/names'

export function takenNamesFor(
  profiles: ReadonlyArray<{ id: string; name: string }>,
  editingId: string | null | undefined,
): Set<string> {
  return new Set(profiles.filter((p) => p.id !== editingId).map((p) => normalizeProfileName(p.name)))
}
