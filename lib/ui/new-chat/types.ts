/**
 * The New Chat dialog's shapes: the roster and reference rows it reads, a seat,
 * what the form shows and what the operator changed.
 *
 * @module lib/ui/new-chat/types
 */

import type { ScenarioSelection } from '@/lib/ui/scenario/scenario-selection'
import type { TimestampConfig } from '@/lib/schemas/types'
import type { ConciergeState } from '@/lib/concierge/chat-override'
/**
 * Scenario option shapes and dropdown tokens are shared with the Salon
 * sidebar's in-chat picker — they live in `lib/ui/scenario/scenario-selection` and are
 * re-exported here so this module stays the New Chat dialog's single import.
 */
export type {
  CharacterScenario,
  ProjectScenarioOption,
  GeneralScenarioOption,
  GroupScenarioOption,
  ScenarioSelection,
} from '@/lib/ui/scenario/scenario-selection'
export {
  CUSTOM_SCENARIO_VALUE,
  PROJECT_SCENARIO_PREFIX,
  GENERAL_SCENARIO_PREFIX,
  GROUP_SCENARIO_PREFIX,
} from '@/lib/ui/scenario/scenario-selection'
import type {
  CharacterScenario,
  ProjectScenarioOption,
  GeneralScenarioOption,
  GroupScenarioOption,
} from '@/lib/ui/scenario/scenario-selection'
import type { OutfitSelection } from '@/lib/ui/wardrobe/outfit-selection'
import type { DisguiseSelection } from '@/lib/schemas/disguise.types'

export interface SystemPrompt {
  id: string
  name: string
  content?: string
  isDefault: boolean
}

export interface Character {
  id: string
  name: string
  title?: string | null
  avatarUrl?: string
  defaultImageId?: string | null
  defaultImage?: {
    id: string
    filepath: string
    url?: string | null
  } | null
  defaultConnectionProfileId?: string | null
  controlledBy?: 'llm' | 'user'
  isFavorite?: boolean
  _count?: {
    chats: number
  }
  systemPrompts?: SystemPrompt[]
  scenarios?: CharacterScenario[]
  defaultPartnerId?: string | null
  defaultTimestampConfig?: TimestampConfig | null
  defaultScenarioId?: string | null
  defaultSystemPromptId?: string | null
  defaultImageProfileId?: string | null
  /**
   * When true, a new chat with this character defaults its Starting Outfit to
   * "Let character choose". Absent/false falls back to defaults (or Compose
   * when there is no usable default outfit).
   */
  canChooseOutfit?: boolean
}

export interface ConnectionProfile {
  id: string
  name: string
  provider?: string
  modelName?: string
}

export interface ImageProfile {
  id: string
  name: string
  provider: string
  modelName: string
}

/** A project as the New Chat dialog shows it (from the project list). */
export interface Project {
  id: string
  name: string
  color?: string | null
}

/**
 * A roleplay template offered in the New Chat dialog's template dropdown.
 * Trimmed from the `/api/v1/roleplay-templates` record — the form only needs
 * enough to label an option.
 */
export interface RoleplayTemplateOption {
  id: string
  name: string
  description?: string | null
  isBuiltIn: boolean
}

export interface SelectedCharacter {
  character: Character
  connectionProfileId: string
  selectedSystemPromptId?: string | null
  /** Ids of the character's subprompts to put in play for this chat. */
  selectedSubpromptIds?: string[]
  controlledBy: 'llm' | 'user'
}

/**
 * Autonomous-room creation slice on NewChatFormState. Only consulted when
 * `autonomous.enabled` is true; the rest of the form continues to operate
 * normally otherwise. Numeric fields are kept in human-friendly units
 * (hours, minutes) and converted to milliseconds at submit time.
 */
export interface NewChatAutonomousState {
  enabled: boolean
  scheduleCron: string
  scheduleFreshnessHours: number | null
  budgetMaxTurns: number | null
  budgetMaxTokens: number | null
  budgetMaxWallClockMinutes: number | null
  budgetEstimatedSpendCapUSD: number | null
  /** Null = inherit user-default visibility from chat_settings. */
  runVisibility: 'owner_only' | 'household' | 'open' | null
  runDestructiveToolsAllowed: boolean
  /**
   * true (default) = the per-run token budget counts only billable cache-miss
   * input + output tokens (prompt-cache hits excluded); false = count every
   * token, including cache reads, the way budgets behaved before cache-read
   * normalization.
   */
  budgetExcludeCacheHits: boolean
  /**
   * The words last typed in the number fields, by field; never sent. A field
   * whose words cannot be read holds null, and must not be saved as "not set":
   * see `unreadableAutonomousFields` (`./autonomous-room`).
   */
  typed?: Partial<Record<string, string>>
}

/**
 * What the form shows: the casting defaults the server resolved for this cast
 * (`?action=casting-defaults`), with the operator's {@link NewChatOverrides}
 * laid over them. Derived on every render — never stored — so a cast change
 * re-seeds every default the operator has not touched.
 */
export interface NewChatFormState {
  /** '' = no image profile. */
  imageProfileId: string
  /** The Concierge state the chat is created with. */
  conciergeState: ConciergeState
  /** Roleplay template for the new chat; `null` means "no template". */
  roleplayTemplateId: string | null
  /** Free-text notes — layered beneath the preset, or the whole scene under Custom. */
  scenario: string
  /** The one preset pointer — what the dropdown shows. */
  scenarioSelection: ScenarioSelection
  timestampConfig: TimestampConfig | null
  avatarGenerationEnabled: boolean
  /** The outfit choices the operator made; seats not named take the server's mode. */
  outfitSelections: OutfitSelection[]
  autonomous: NewChatAutonomousState
}

/**
 * Only what the operator changed. Every key absent here is absent from the
 * create request, and the server applies its default — the same one the form
 * showed. The scenario (preset + notes) is one unit, as the server treats it.
 */
export interface NewChatOverrides {
  scenario?: { selection: ScenarioSelection; notes: string }
  roleplayTemplateId?: string | null
  conciergeState?: ConciergeState
  timestampConfig?: TimestampConfig | null
  imageProfileId?: string | null
  avatarGenerationEnabled?: boolean
  outfitSelections?: OutfitSelection[]
  /** "Arrives as" choices; seats not named arrive as the server's rule says. */
  disguiseSelections?: DisguiseSelection[]
  autonomous?: Partial<Omit<NewChatAutonomousState, 'enabled'>>
}
