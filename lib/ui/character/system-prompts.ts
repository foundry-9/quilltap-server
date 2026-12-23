/**
 * The named system prompts editor's types and its blank form. Moved as they
 * were from `components/characters/system-prompts-editor/types.ts` (5.0 port,
 * L11), which re-exports them; shared by both UIs.
 *
 * @module lib/ui/character/system-prompts
 */

export interface CharacterSystemPrompt {
  id: string
  name: string
  content: string
  isDefault: boolean
  createdAt: string
  updatedAt: string
}

export interface PromptTemplate {
  id: string
  name: string
  content: string
  description: string | null
  isBuiltIn: boolean
  category: string | null
  modelHint: string | null
}

export interface PromptFormData {
  name: string
  content: string
  isDefault: boolean
}

export const INITIAL_FORM_DATA: PromptFormData = {
  name: '',
  content: '',
  isDefault: false,
}
