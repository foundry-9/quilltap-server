/**
 * Whether a connection profile allows tool use.
 *
 * `allowToolUse` is the profile's own master switch, and a profile that does
 * not say allows it. That is the whole rule, and this is its one statement:
 * the Salon's `buildTools`, the consoles' refusal and fallback finders, the
 * provider-fallback tier picker, the wardrobe design route and the help chat's
 * eligibility list all ask here rather than compare the field themselves.
 *
 * Types only, so client code may import it.
 *
 * @module llm/profile-tools
 */

import type { ConnectionProfile } from '@/lib/schemas/types'

export function profileAllowsTools(profile: Pick<ConnectionProfile, 'allowToolUse'>): boolean {
  return profile.allowToolUse !== false
}
