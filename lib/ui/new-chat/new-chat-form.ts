/**
 * The New Chat dialog's rules, without a framework: how a character takes a
 * seat, how the cast is seeded and re-seated, what the form shows (the
 * server's casting defaults with the operator's overrides laid over them) and
 * what the create request carries (the cast plus the overrides alone). Shared
 * by React's `useNewChat` (`components/new-chat/hooks/useNewChat.ts`, where
 * this came from) and the Angular `NewChatStore`
 * (`web/src/app/surfaces/new-chat/new-chat-store.ts`).
 *
 * Client-safe.
 *
 * Design of record: docs/developer/features/complete/refactor-green-room-and-opening.md (D8)
 *
 * @module lib/ui/new-chat/new-chat-form
 */

import { resolveDefaultSystemPromptId } from '@/lib/characters/default-system-prompt'
import type { CastingDefaults } from '@/lib/chat/opening/defaults.types'
import type { ConciergeState } from '@/lib/concierge/chat-override'
import { resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage'
import type { TimestampConfig } from '@/lib/schemas/settings.types'
import {
  scenarioSelectionToPayload,
  toScenarioOption,
  type GroupScenarioOption,
  type ScenarioOption,
  type ScenarioSelection,
} from '@/lib/ui/scenario/scenario-selection'

import { defaultSeatPlan, type DefaultSeatPlan } from './default-seat'
import type {
  Character,
  ConnectionProfile,
  NewChatAutonomousState,
  NewChatFormState,
  NewChatOverrides,
  Project,
  RoleplayTemplateOption,
  SelectedCharacter,
} from './types'

/** What the New Chat form may start from. */
export interface NewChatOptions {
  initialCharacterId?: string
  projectId?: string
  /**
   * "Change of venue" continuation mode: the create request carries
   * `continuationFromChatId` so the server replays the source chat's tail.
   */
  continuationFromChatId?: string
  /** Pre-selected LLM character IDs (continuation mode). */
  initialSelectedCharacterIds?: string[]
  /** The characters the operator played in the source chat, ticked (continuation mode). */
  initialUserCharacterIds?: string[]
  /** The source chat's choices, carried over as the operator's own (continuation mode). */
  initialImageProfileId?: string | null
  initialAvatarGenerationEnabled?: boolean
  initialTimestampConfig?: TimestampConfig | null
  initialConciergeState?: ConciergeState | null
  /** Start in autonomous-room mode. */
  initialAutonomous?: boolean
}

/**
 * The tiers as re-read by `refetchScenarioTiers`, so a caller can check what
 * the picker now offers without waiting for a re-render. `null` = not re-read
 * (tier not applicable, or the fetch failed).
 */
export interface RefetchedScenarioTiers {
  general: ScenarioOption[] | null
  project: ScenarioOption[] | null
  group: GroupScenarioOption[] | null
}

/** The date-and-time fields the operator types (the rest are choices). */
const TYPED_TIMESTAMP_FIELDS = ['customFormat', 'fictionalBaseTimestamp', 'timezone'] as const

/**
 * Whether the New Chat form holds typed work (#619): starting-scenario notes
 * (the dialog always opens without any), or a typed date-and-time field —
 * custom format, fictional start, time zone — that differs from what the
 * dialog opened with (`openingTimestamp`: the carried-over or default
 * configuration). Picks from lists are choices, not typed work.
 */
export function hasTypedNewChatWork(state: NewChatFormState, openingTimestamp: TimestampConfig | null): boolean {
  if (state.scenario.trim().length > 0) return true
  const now = state.timestampConfig
  if (!now) return false
  return TYPED_TIMESTAMP_FIELDS.some((field) => (now[field] || null) !== (openingTimestamp?.[field] || null))
}

export const AUTONOMOUS_DEFAULTS: Omit<NewChatAutonomousState, 'enabled'> = {
  scheduleCron: '',
  scheduleFreshnessHours: null,
  budgetMaxTurns: null,
  budgetMaxTokens: null,
  budgetMaxWallClockMinutes: null,
  budgetEstimatedSpendCapUSD: null,
  runVisibility: null,
  runDestructiveToolsAllowed: false,
  budgetExcludeCacheHits: true,
}

export type GroupScenariosResponse = {
  groupScenarios?: Array<{ groupId: string; groupName: string; scenarios?: ScenarioOption[] }>
}

/** Flatten `/api/v1/groups?action=scenarios`' grouped payload into picker options. */
export function flattenGroupScenarios(data: GroupScenariosResponse): GroupScenarioOption[] {
  const flat: GroupScenarioOption[] = []
  for (const group of data.groupScenarios || []) {
    for (const s of group.scenarios || []) {
      flat.push({ ...toScenarioOption(s), groupId: group.groupId, groupName: group.groupName })
    }
  }
  return flat
}

export const toScenarioOptions = (data: { scenarios?: ScenarioOption[] }): ScenarioOption[] =>
  (data.scenarios || []).map((s) => toScenarioOption(s))

/** The scenario default as the dropdown's selection (the kinds line up one to one). */
export function scenarioDefaultAsSelection(defaults: CastingDefaults | null): ScenarioSelection {
  return defaults?.scenario ?? { kind: 'custom' }
}

/** The create request's scenario keys, for an overridden scenario (one unit). */
export function scenarioOverrideAsRequest(scenario: { selection: ScenarioSelection; notes: string }): Record<string, unknown> {
  const notes = scenario.notes
  if (scenario.selection.kind === 'custom') {
    // Custom with no notes is an explicit "no scenario": an empty `scenario`
    // names the unit, so the server does not fall back to the default.
    return { scenario: notes }
  }
  return { ...scenarioSelectionToPayload(scenario.selection), ...(notes ? { scenario: notes } : {}) }
}

/** The autonomous overrides as create-request fields (hours/minutes → ms). */
export function autonomousOverridesAsRequest(auto: NewChatOverrides['autonomous']): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  if (!auto) return body
  if (auto.scheduleCron !== undefined && auto.scheduleCron.trim().length > 0) {
    body.scheduleCron = auto.scheduleCron.trim()
  }
  if (auto.scheduleFreshnessHours != null && auto.scheduleFreshnessHours > 0) {
    body.scheduleFreshnessWindowMs = auto.scheduleFreshnessHours * 60 * 60 * 1000
  }
  if (auto.budgetMaxTurns != null && auto.budgetMaxTurns > 0) body.budgetMaxTurns = auto.budgetMaxTurns
  if (auto.budgetMaxTokens != null && auto.budgetMaxTokens > 0) body.budgetMaxTokens = auto.budgetMaxTokens
  if (auto.budgetMaxWallClockMinutes != null && auto.budgetMaxWallClockMinutes > 0) {
    body.budgetMaxWallClockMs = auto.budgetMaxWallClockMinutes * 60 * 1000
  }
  if (auto.budgetEstimatedSpendCapUSD != null && auto.budgetEstimatedSpendCapUSD > 0) {
    body.budgetEstimatedSpendCapUSD = auto.budgetEstimatedSpendCapUSD
  }
  if (auto.runVisibility) body.runVisibility = auto.runVisibility
  if (auto.runDestructiveToolsAllowed !== undefined) body.runDestructiveToolsAllowed = auto.runDestructiveToolsAllowed
  if (auto.budgetExcludeCacheHits !== undefined) body.budgetExcludeCacheHits = auto.budgetExcludeCacheHits
  return body
}

/** The operator's carried-over choices (continuation mode), as initial overrides. */
export function initialOverridesFrom(options: NewChatOptions): NewChatOverrides {
  const overrides: NewChatOverrides = {}
  if (options.initialImageProfileId) overrides.imageProfileId = options.initialImageProfileId
  if (options.initialAvatarGenerationEnabled !== undefined) {
    overrides.avatarGenerationEnabled = options.initialAvatarGenerationEnabled
  }
  if (options.initialTimestampConfig) overrides.timestampConfig = options.initialTimestampConfig
  if (options.initialConciergeState) overrides.conciergeState = options.initialConciergeState
  return overrides
}

/**
 * A character's seat as it first enters the cast: an LLM seat takes the
 * character's own connection profile (else the most-used one) and their
 * default system prompt; the operator's chair takes neither.
 */
export function seat(character: Character, controlledBy: 'llm' | 'user', profiles: ConnectionProfile[]): SelectedCharacter {
  if (controlledBy === 'user') {
    return { character, connectionProfileId: '', selectedSystemPromptId: null, controlledBy }
  }
  return {
    character,
    // The shared rule: a deleted character default is skipped (#246)
    connectionProfileId: resolveDefaultConnectionProfileId(character, profiles) || profiles[0]?.id || '',
    selectedSystemPromptId: resolveDefaultSystemPromptId(character) ?? null,
    controlledBy,
  }
}

/** The cast with a {@link DefaultSeatPlan} applied: a seat ticked, or a played seat added. */
export function applyDefaultSeatPlan(
  cast: SelectedCharacter[],
  plan: DefaultSeatPlan,
  profiles: ConnectionProfile[],
): SelectedCharacter[] {
  if (!plan) return cast
  if (plan.kind === 'add') return [...cast, seat(plan.character, 'user', profiles)]
  const ids = new Set(plan.characterIds)
  return cast.map((sc) => (ids.has(sc.character.id) ? seat(sc.character, 'user', profiles) : sc))
}

// --- Reference rows ----------------------------------------------------------

/** A project list row, as the project pickers show it. */
export function toPickerProject(p: Project): Project {
  return { id: p.id, name: p.name, color: p.color ?? null }
}

/** A roleplay template row, as the template dropdown shows it. */
export function toTemplateOption(t: {
  id: string
  name: string
  description?: string | null
  isBuiltIn?: boolean
}): RoleplayTemplateOption {
  return { id: t.id, name: t.name, description: t.description ?? null, isBuiltIn: Boolean(t.isBuiltIn) }
}

// --- The casting-defaults read -----------------------------------------------

/** What the casting defaults depend on. */
export interface CastingDefaultsInput {
  selectedCharacters: SelectedCharacter[]
  projectId: string | null
  continuationFromChatId: string | null
  chatType: 'salon' | 'autonomous'
}

/** The casting-defaults read's cache filters for a prospective cast. */
export function castingDefaultsFilters(input: CastingDefaultsInput) {
  return {
    characterIds: input.selectedCharacters.map((sc) => sc.character.id).join(','),
    userCharacterIds: input.selectedCharacters
      .filter((sc) => sc.controlledBy === 'user')
      .map((sc) => sc.character.id)
      .join(','),
    projectId: input.projectId,
    continuationFromChatId: input.continuationFromChatId,
    chatType: input.chatType,
  }
}

/** The casting-defaults read's address. */
export function castingDefaultsUrl(filters: ReturnType<typeof castingDefaultsFilters>): string {
  const { characterIds, chatType, userCharacterIds, projectId, continuationFromChatId } = filters
  const params = new URLSearchParams({ action: 'casting-defaults', characterIds, chatType })
  if (userCharacterIds) params.set('userCharacterIds', userCharacterIds)
  if (projectId) params.set('projectId', projectId)
  if (continuationFromChatId) params.set('continuationFromChatId', continuationFromChatId)
  return `/api/v1/chats?${params.toString()}`
}

// --- The cast ----------------------------------------------------------------

/** The cast the dialog opens with, from the roster: a continuation's, one character's, or nobody. */
export function seededCast(input: {
  characters: readonly Character[]
  profiles: ConnectionProfile[]
  /** A continuation's LLM characters. */
  selectedIds: readonly string[]
  /** The characters the operator played in the source chat. */
  playedIds: readonly string[]
  /** The one character the dialog was opened for. */
  characterId?: string
  autonomous: boolean
}): SelectedCharacter[] {
  const { characters, profiles, selectedIds, playedIds, characterId, autonomous } = input
  let seeded: SelectedCharacter[] = []
  if (selectedIds.length > 0 || playedIds.length > 0) {
    // Continuation: the source chat's cast, with everyone the operator played
    // ticked (an autonomous room's continuation plays nobody).
    const played = new Set(autonomous ? [] : playedIds)
    for (const cid of [...selectedIds, ...played]) {
      const char = characters.find((c) => c.id === cid)
      if (char && !seeded.some((sc) => sc.character.id === cid)) {
        seeded.push(seat(char, played.has(cid) ? 'user' : 'llm', profiles))
      }
    }
  } else if (characterId) {
    const char = characters.find((c) => c.id === characterId)
    if (char) {
      seeded.push(seat(char, 'llm', profiles))
      // The default seat is chosen with the seed, so the dialog knows at once
      // whether the picker can stay folded.
      if (!autonomous) seeded = applyDefaultSeatPlan(seeded, defaultSeatPlan(seeded, characters), profiles)
    }
  }
  return seeded
}

/**
 * What the default seat rule answers to: the cast, the mode, and the roster's
 * facts. The rule is asked once per key, so a seat the operator unticked stays
 * unticked until one of these changes.
 */
export function defaultSeatKey(
  cast: readonly SelectedCharacter[],
  roster: readonly Character[],
  autonomous: boolean,
): string {
  const castIds = cast.map((sc) => sc.character.id).sort().join(',')
  const lone = cast.length === 1 ? cast[0].character : null
  const partnerId = lone ? (roster.find((c) => c.id === lone.id) ?? lone).defaultPartnerId ?? '' : ''
  const personaIds = roster.filter((c) => c.controlledBy === 'user').map((c) => c.id).join(',')
  return `${castIds}|${autonomous ? 'room' : 'as'}|${partnerId}|${personaIds}`
}

/** The cast for an autonomous room: every played seat handed to the AI. */
export function castForRoom(cast: SelectedCharacter[], profiles: ConnectionProfile[]): SelectedCharacter[] {
  return cast.map((sc) => (sc.controlledBy === 'user' ? seat(sc.character, 'llm', profiles) : sc))
}

/** The cast with `playedIds` ticked again (back from an autonomous room). */
export function castWithPlayed(
  cast: SelectedCharacter[],
  playedIds: readonly string[],
  profiles: ConnectionProfile[],
): SelectedCharacter[] {
  const remembered = new Set(playedIds)
  return cast.map((sc) => (remembered.has(sc.character.id) ? seat(sc.character, 'user', profiles) : sc))
}

/** The cast with one member's tick changed. */
export function castWithSeatPlayed(
  cast: SelectedCharacter[],
  characterId: string,
  played: boolean,
  profiles: ConnectionProfile[],
): SelectedCharacter[] {
  return cast.map((sc) =>
    sc.character.id === characterId && (sc.controlledBy === 'user') !== played
      ? seat(sc.character, played ? 'user' : 'llm', profiles)
      : sc,
  )
}

// --- defaults ⊕ overrides ----------------------------------------------------

/** The Concierge state a chat gets when none is named. */
export function conciergeStateByDefault(defaults: CastingDefaults | null): ConciergeState {
  return defaults?.conciergeState ?? 'moderated'
}

/** What the form shows: the server's defaults with the operator's overrides laid over them. */
export function newChatFormState(
  overrides: NewChatOverrides,
  defaults: CastingDefaults | null,
  autonomousEnabled: boolean,
): NewChatFormState {
  const scenario = overrides.scenario
  return {
    imageProfileId:
      overrides.imageProfileId !== undefined ? overrides.imageProfileId ?? '' : defaults?.imageProfileId ?? '',
    conciergeState: overrides.conciergeState ?? conciergeStateByDefault(defaults),
    roleplayTemplateId:
      overrides.roleplayTemplateId !== undefined ? overrides.roleplayTemplateId : defaults?.roleplayTemplateId ?? null,
    scenario: scenario?.notes ?? '',
    scenarioSelection: scenario?.selection ?? scenarioDefaultAsSelection(defaults),
    timestampConfig:
      overrides.timestampConfig !== undefined ? overrides.timestampConfig : defaults?.timestampConfig ?? null,
    avatarGenerationEnabled: overrides.avatarGenerationEnabled ?? defaults?.avatarGenerationEnabled ?? false,
    outfitSelections: overrides.outfitSelections ?? [],
    autonomous: { ...AUTONOMOUS_DEFAULTS, ...overrides.autonomous, enabled: autonomousEnabled },
  }
}

/** The overrides once the cast has changed: a character's own scenario leaves with the cast that offered it. */
export function withoutCharacterScenario(prev: NewChatOverrides): NewChatOverrides {
  if (prev.scenario?.selection.kind !== 'character') return prev
  const next = { ...prev }
  if (prev.scenario.notes) next.scenario = { selection: { kind: 'custom' }, notes: prev.scenario.notes }
  else delete next.scenario
  return next
}

// --- The create request ------------------------------------------------------

/** The body of `POST /api/v1/chats`: the cast, where and how the dialog was opened, and the overrides alone. */
export function createChatRequest(input: {
  selectedCharacters: readonly SelectedCharacter[]
  projectId: string | null
  continuationFromChatId?: string | null
  autonomous: boolean
  overrides: NewChatOverrides
}): Record<string, unknown> {
  const { selectedCharacters, projectId, continuationFromChatId, autonomous, overrides } = input
  const body: Record<string, unknown> = {
    participants: selectedCharacters.map((sc) => ({
      type: 'CHARACTER' as const,
      characterId: sc.character.id,
      connectionProfileId: sc.controlledBy === 'llm' ? sc.connectionProfileId : undefined,
      selectedSystemPromptId: sc.selectedSystemPromptId || undefined,
      selectedSubpromptIds:
        sc.controlledBy === 'llm' && sc.selectedSubpromptIds && sc.selectedSubpromptIds.length > 0
          ? sc.selectedSubpromptIds
          : undefined,
      controlledBy: sc.controlledBy,
    })),
  }
  if (projectId) body.projectId = projectId
  if (continuationFromChatId) body.continuationFromChatId = continuationFromChatId
  if (autonomous) body.chatType = 'autonomous'

  // The overrides, and nothing else.
  if (overrides.scenario) Object.assign(body, scenarioOverrideAsRequest(overrides.scenario))
  if (overrides.roleplayTemplateId !== undefined) body.roleplayTemplateId = overrides.roleplayTemplateId
  if (overrides.conciergeState !== undefined) body.conciergeState = overrides.conciergeState
  if (overrides.timestampConfig) body.timestampConfig = overrides.timestampConfig
  // null is the operator's "No image generation", which must reach the server
  // or the default profile would be applied anyway.
  if (overrides.imageProfileId !== undefined) body.imageProfileId = overrides.imageProfileId
  if (overrides.avatarGenerationEnabled !== undefined && !autonomous) {
    body.avatarGenerationEnabled = overrides.avatarGenerationEnabled
  }
  const castIds = new Set(selectedCharacters.map((sc) => sc.character.id))
  const outfitSelections = (overrides.outfitSelections ?? []).filter((s) => castIds.has(s.characterId))
  if (outfitSelections.length > 0) body.outfitSelections = outfitSelections
  const disguiseSelections = (overrides.disguiseSelections ?? []).filter((s) => castIds.has(s.characterId))
  if (disguiseSelections.length > 0) body.disguiseSelections = disguiseSelections
  if (autonomous) Object.assign(body, autonomousOverridesAsRequest(overrides.autonomous))
  return body
}
