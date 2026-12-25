/**
 * What the casting-defaults read answers with, as types alone: the New Chat
 * dialog reads them in the browser, and a type import of the server-only
 * `defaults.ts` would put everything behind it into the Angular compiler's
 * program. `defaults.ts` re-exports them.
 *
 * @module chat/opening/defaults.types
 */

import type { ConciergeState } from '@/lib/concierge/chat-override'
import type { DisguiseSelectionMode } from '@/lib/schemas/disguise.types'
import type { TimestampConfig } from '@/lib/schemas/settings.types'
import type { OutfitSelectionMode } from '@/lib/schemas/wardrobe.types'
import type { OutfitSummary } from '@/lib/wardrobe/outfit-summary.types'

/** The scenario a cast opens in when the operator picks none. */
export type CastingScenarioDefault =
  | { kind: 'custom' }
  | { kind: 'character'; scenarioId: string }
  | { kind: 'project'; path: string }
  | { kind: 'general'; path: string }

export interface CastingDefaults {
  title: string
  timestampConfig: TimestampConfig | null
  imageProfileId: string | null
  roleplayTemplateId: string | null
  avatarGenerationEnabled: boolean | null
  toolDefaults: { disabledTools: string[]; disabledToolGroups: string[] }
  documentEditingMode: boolean
  /** What the chat starts as when the request names no state. */
  conciergeState: ConciergeState
  scenario: CastingScenarioDefault
  /** characterId → the outfit mode that seat arrives in when none is chosen. */
  outfitModes: Record<string, OutfitSelectionMode>
  /** A continuation's source chat's outfits, by character; null otherwise. */
  previousOutfits: OutfitSummary | null
  /** characterId → the disguise mode that seat arrives in when none is chosen. */
  disguiseModes: Record<string, DisguiseSelectionMode>
  /** characterId → the disguise the source chat has them in now (name, portrait). */
  previousDisguises: Record<string, { name: string; portraitUrl: string | null }>
}
