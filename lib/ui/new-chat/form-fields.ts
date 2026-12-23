/**
 * What the New Chat form works out from its state: the scenario a selection
 * previews, which of a character's scenarios are offered, which scene a save
 * from the Scenario Builder selects, and the folded fields that hold
 * something. Shared by both UIs; moved from
 * `components/new-chat/NewChatForm.tsx` (5.0 port, L2).
 *
 * Pure and client-safe.
 *
 * @module lib/ui/new-chat/form-fields
 */

import { resolveDefaultSystemPromptId } from '@/lib/characters/default-system-prompt'
import type { ConciergeState } from '@/lib/concierge/chat-override'
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target'
import type {
  CharacterScenario,
  GroupScenarioOption,
  ScenarioOption,
  ScenarioSelection,
} from '@/lib/ui/scenario/scenario-selection'

import type { RefetchedScenarioTiers } from './new-chat-form'
import type { NewChatFormState, NewChatOverrides, SelectedCharacter } from './types'

/**
 * What the dropdown offers of a character's own scenarios. Archived ones are
 * hidden unless asked for, with one exception: whatever is currently selected
 * always stays in the list. Null when there is nothing to offer.
 */
export function offeredCharacterScenarios(
  scenarios: readonly CharacterScenario[],
  showArchived: boolean,
  selectedId: string | null,
): CharacterScenario[] | null {
  const visible = scenarios.filter((s) => showArchived || s.archived !== true || s.id === selectedId)
  return visible.length > 0 ? visible : null
}

/** The body behind a selection, from the option lists; null when none of them holds it. */
export function scenarioPresetBody(
  selection: ScenarioSelection,
  lists: {
    projectScenarios: readonly ScenarioOption[]
    generalScenarios: readonly ScenarioOption[]
    groupScenarios: readonly GroupScenarioOption[]
    characterScenarios: readonly CharacterScenario[]
  },
): string | null {
  switch (selection.kind) {
    case 'project':
      return lists.projectScenarios.find((s) => s.path === selection.path)?.body ?? null
    case 'general':
      return lists.generalScenarios.find((s) => s.path === selection.path)?.body ?? null
    case 'group':
      return lists.groupScenarios.find((s) => s.path === selection.path && s.groupId === selection.groupId)?.body ?? null
    case 'character':
      return lists.characterScenarios.find((s) => s.id === selection.scenarioId)?.content ?? null
    default:
      return null
  }
}

/**
 * The selection for a scene just saved, when this form's picker now offers it:
 * checked against the freshly re-read tiers (a tier this surface doesn't show,
 * or a group no LLM cast member belongs to, is not offered); a character's own
 * list only when exactly one LLM character is cast.
 */
export function savedSceneSelection(
  target: SavedScenarioTarget,
  fresh: RefetchedScenarioTiers | null | undefined,
  form: { projectId: string | null; characterId: string | null },
): ScenarioSelection | null {
  switch (target.kind) {
    case 'general':
      return fresh?.general?.some((s) => s.path === target.path) ? { kind: 'general', path: target.path } : null
    case 'project':
      return target.projectId === form.projectId && fresh?.project?.some((s) => s.path === target.path)
        ? { kind: 'project', path: target.path }
        : null
    case 'group':
      return fresh?.group?.some((s) => s.groupId === target.groupId && s.path === target.path)
        ? { kind: 'group', groupId: target.groupId, path: target.path }
        : null
    case 'character':
      return form.characterId === target.characterId ? { kind: 'character', scenarioId: target.scenarioId } : null
  }
}

/** The cast with a scene just saved to one member's own scenarios added to their record. */
export function castWithScenario(
  cast: SelectedCharacter[],
  target: Extract<SavedScenarioTarget, { kind: 'character' }>,
): SelectedCharacter[] {
  return cast.map((sc) =>
    sc.character.id === target.characterId
      ? {
          ...sc,
          character: {
            ...sc.character,
            scenarios: [
              ...(sc.character.scenarios ?? []),
              { id: target.scenarioId, title: target.title, content: target.content },
            ],
          },
        }
      : sc,
  )
}

/**
 * Folded fields that hold something — a value preselected by a project, a
 * character's chat defaults, a continuation or a pick — named under the closed
 * **More options** so nothing rides along unseen.
 */
export function foldedFieldsInUse(input: {
  /** The single LLM character, when the form shows that character's controls. */
  singleLlm: SelectedCharacter | null
  state: NewChatFormState
  overrides: NewChatOverrides
  hasTemplates: boolean
  /** The cast has a member (the outfit and disguise rows show). */
  hasCast: boolean
  conciergeDefaultState: ConciergeState
}): string[] {
  const { singleLlm, state, overrides, hasTemplates, hasCast, conciergeDefaultState } = input
  const isAutonomous = state.autonomous.enabled
  const inUse: string[] = []
  if (
    singleLlm &&
    (singleLlm.character.systemPrompts?.length ?? 0) > 1 &&
    singleLlm.selectedSystemPromptId &&
    singleLlm.selectedSystemPromptId !== resolveDefaultSystemPromptId(singleLlm.character)
  ) {
    inUse.push('System Prompt')
  }
  if ((singleLlm?.selectedSubpromptIds?.length ?? 0) > 0) inUse.push('Subprompts')
  if (hasTemplates && state.roleplayTemplateId) inUse.push('Roleplay Template')
  if (state.imageProfileId) inUse.push('Image Generation Profile')
  if (state.conciergeState !== conciergeDefaultState) inUse.push('The Concierge')
  if (state.scenarioSelection.kind !== 'custom' || state.scenario.trim().length > 0) inUse.push('Starting Scenario')
  if (hasCast && state.outfitSelections.length > 0) inUse.push('Starting Outfit')
  if (hasCast && (overrides.disguiseSelections?.length ?? 0) > 0) inUse.push('Arrives as')
  if (!isAutonomous && state.avatarGenerationEnabled) inUse.push('Auto-generate character avatars')
  if (!isAutonomous && state.timestampConfig && state.timestampConfig.mode !== 'NONE') inUse.push('Date and time')
  return inUse
}
