/**
 * The words for a refusal the Atlas's routes answered with a code. Shared by
 * the React and the Angular Atlas. Client-safe: pure.
 *
 * @module lib/atlas/refusal
 */

import { AtlasRequestError } from '@/lib/atlas/request'
import { describeItemRefusal } from '@/lib/folder-browser/item-tier'

/** The words for a refusal the server answered with a code. */
export function describeAtlasRefusal(error: unknown, fallback: string): string {
  return describeItemRefusal(error, fallback, {
    RequestError: AtlasRequestError,
    nameTaken: (name) =>
      `An entry called "${name}" is already filed in this atlas. Choose another name, or give the newcomer the name as an alias instead.`,
  })
}
