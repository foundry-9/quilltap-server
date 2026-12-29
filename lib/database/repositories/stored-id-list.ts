/**
 * A JSON id-list column as a raw query returns it (`consolidatedFrom`,
 * `relatedMemoryIds`, `keywords`).
 *
 * @module database/repositories/stored-id-list
 */

import { parseJsonOr } from '@/lib/utils/safe-json';

/**
 * The strings a stored list holds, or null when the text is there and is not a
 * JSON array. Null is "could not be read" and never "names nothing": a caller
 * that deletes or keeps by the list must tell the two apart.
 */
export function readStoredIdList(raw: string | null | undefined): string[] | null {
  if (!raw) return [];
  const parsed = parseJsonOr<unknown[] | null>(raw, null, Array.isArray);
  return parsed && parsed.filter((x): x is string => typeof x === 'string');
}
