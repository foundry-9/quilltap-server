/**
 * The character AI Wizard's fields, its request, what it generates and the
 * words its lists use.
 */

import { parseLLMJson } from '@/lib/llm/llm-json'
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints'

export type WizardStep = 1 | 2 | 3 | 4

export type DescriptionSourceType = 'existing' | 'upload' | 'gallery' | 'document' | 'skip'

export type GeneratableField =
  | 'name'
  | 'title'
  | 'identity'
  | 'description'
  | 'manifesto'
  | 'personality'
  | 'scenarios'
  | 'exampleDialogues'
  | 'firstMessage'
  | 'systemPrompt'
  | 'properties'
  | 'physicalDescription'
  | 'wardrobeItems'

export interface GenerationProgress {
  /** Fields with a call under way. Several run at once. */
  inFlightFields: GeneratableField[]
  completedFields: GeneratableField[]
  snippets: Record<string, string>
  errors: Record<string, string>
}

export interface GeneratedPhysicalDescription {
  headAndShouldersPrompt: string
  shortPrompt: string
  mediumPrompt: string
  longPrompt: string
  completePrompt: string
  fullDescription: string
}

export interface GeneratedWardrobeItem {
  title: string
  description: string
  /** Terse literal visual cue for image generation; never Markdown. */
  imagePrompt?: string
  types: string[]
  appropriateness?: string
  /** Part of the character's default outfit. */
  isDefault?: boolean
  /** Composite outfit: titles of other items in the same batch it bundles. */
  components?: string[]
  /** Composite-only: clear the designated slots on equip instead of layering. */
  replace?: boolean
}

export interface GeneratedProperties {
  pronouns: { subject: string; object: string; possessive: string } | null
  aliases: string[]
}

export interface GeneratedCharacterData {
  name?: string
  title?: string
  identity?: string
  description?: string
  manifesto?: string
  personality?: string
  scenarios?: Array<{ title: string; content: string }> | string  // string when LLM returns unparseable JSON
  exampleDialogues?: string
  firstMessage?: string
  systemPrompt?: string
  properties?: GeneratedProperties
  physicalDescription?: GeneratedPhysicalDescription
  wardrobeItems?: GeneratedWardrobeItem[]
}

/** The scenarios of a list the model wrote: an entry with no words is left out, and one with no title gets one. */
function readScenarioList(list: readonly unknown[]): Array<{ title: string; content: string }> {
  return list.flatMap((entry) => {
    const { title, content } = (entry ?? {}) as { title?: unknown; content?: unknown }
    if (typeof content !== 'string' || !content.trim()) return []
    return [{ title: typeof title === 'string' && title.trim() ? title : 'Generated', content }]
  })
}

/**
 * Normalize scenarios from GeneratedCharacterData — handles both parsed arrays
 * and raw strings (returned when LLM JSON parsing fails in the wizard service).
 */
export function normalizeGeneratedScenarios(
  scenarios: GeneratedCharacterData['scenarios']
): Array<{ title: string; content: string }> {
  if (!scenarios) return []
  if (Array.isArray(scenarios)) return readScenarioList(scenarios)
  // Try to parse raw string
  try {
    const parsed = parseLLMJson<unknown>(scenarios)
    if (Array.isArray(parsed)) return readScenarioList(parsed)
  } catch {
    // Return as a single "Generated" scenario with the raw text as content
    return [{ title: 'Generated', content: scenarios }]
  }
  return []
}

/**
 * The character's current field values as the wizard sees them — sent to the
 * API as `existingData` and threaded through the modal and hook props as
 * `currentData`. A type alias rather than an interface so it stays assignable
 * to the `Record<string, unknown>` surfaces that receive it.
 */
export type WizardCharacterData = {
  title?: string
  identity?: string
  description?: string
  manifesto?: string
  personality?: string
  scenarios?: Array<{ id: string; title: string; content: string }>
  exampleDialogues?: string
  systemPrompt?: string
  firstMessage?: string
  pronouns?: { subject: string; object: string; possessive: string } | null
  aliases?: string[]
}

export interface AIWizardRequest {
  primaryProfileId: string
  visionProfileId?: string

  sourceType: DescriptionSourceType
  imageId?: string
  documentId?: string

  characterName: string
  existingData?: WizardCharacterData

  background: string

  fieldsToGenerate: GeneratableField[]

  characterId?: string
}

export interface AIWizardResponse {
  success: boolean
  generated: GeneratedCharacterData
  errors?: Record<string, string>
}


export const FIELD_LABELS: Record<GeneratableField, string> = {
  name: 'Name',
  title: 'Title',
  identity: 'Identity',
  description: 'Description',
  manifesto: 'Manifesto',
  personality: 'Personality',
  scenarios: 'Scenarios',
  exampleDialogues: 'Example Dialogues',
  firstMessage: 'First Message',
  systemPrompt: 'System Prompt',
  properties: 'Properties (Pronouns & Aliases)',
  physicalDescription: 'Physical Description',
  wardrobeItems: 'Wardrobe',
}

// Checkbox descriptions single-source their field-vantage wording from
// PROMPT_FIELD_HINTS (helpers only — the checkbox list is tight on space; the
// worked examples surface in GenerationStep's review pane). Wizard-specific
// operational notes are appended after the shared helper.
export const FIELD_DESCRIPTIONS: Record<GeneratableField, string> = {
  name: 'The character\'s name',
  title: 'A short epithet or title (e.g., "The Wanderer")',
  identity: PROMPT_FIELD_HINTS.identity.helper,
  description: PROMPT_FIELD_HINTS.description.helper,
  manifesto: PROMPT_FIELD_HINTS.manifesto.helper,
  personality: PROMPT_FIELD_HINTS.personality.helper,
  scenarios: `${PROMPT_FIELD_HINTS.scenario.helper} Generates 2-3 named scenarios with distinct settings.`,
  exampleDialogues: PROMPT_FIELD_HINTS.exampleDialogues.helper,
  firstMessage: PROMPT_FIELD_HINTS.firstMessage.helper,
  systemPrompt: PROMPT_FIELD_HINTS.systemPrompt.helper,
  properties: 'Structured facts: pronouns and aliases (nicknames others use)',
  physicalDescription: `${PROMPT_FIELD_HINTS.physicalDescription.helper} The person only — clothing lives in the wardrobe.`,
  wardrobeItems: 'Clothing, accessories, hairstyles, and composite outfits (top, bottom, footwear, accessories, hair)',
}
