/**
 * Which connection profile an agent run starts on before the operator picks
 * one: the surface's preferred profile when it names one that exists (tools or
 * not), else the default profile if it can use tools, else the first that
 * can, else the first.
 *
 * The middle two steps are the one default pick (`pickProfileId`, with
 * "can use tools" as its `usable` predicate and the first usable profile as
 * its last resort). The preferred step stays here because it takes the
 * profile whether or not it can use tools, which `pickProfileId`'s preferred
 * step would not; the final "the first profile" is this surface's own
 * fallback.
 *
 * @module components/agent-stream/pick-tool-profile
 */

import { pickProfileId } from '@/lib/profiles/pick'

interface ToolProfile {
  id: string
  isDefault?: boolean
  allowToolUse?: boolean
}

const canUseTools = (profile: ToolProfile): boolean => !!profile.allowToolUse

export function pickToolProfileId(profiles: readonly ToolProfile[], preferredId?: string | null): string {
  if (preferredId && profiles.some((p) => p.id === preferredId)) return preferredId
  return pickProfileId(profiles, { usable: canUseTools, lastResort: 'first' }) ?? profiles[0]?.id ?? ''
}
