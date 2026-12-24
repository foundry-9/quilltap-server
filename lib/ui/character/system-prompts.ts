/**
 * The named system prompts editor's types and its blank form.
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
