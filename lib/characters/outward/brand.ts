/**
 * The one place an {@link OutwardCharacter} is made. A grep-test holds that
 * the brand is applied nowhere else.
 *
 * @module characters/outward/brand
 */

import type { OutwardCharacter, OutwardFields } from './types'

export function brandOutward(fields: OutwardFields): OutwardCharacter {
  return { ...fields } as OutwardCharacter
}
