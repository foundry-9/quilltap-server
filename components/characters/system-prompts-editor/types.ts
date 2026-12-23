/**
 * Type definitions for system prompts editor
 */

export interface SystemPromptsEditorProps {
  characterId: string
  characterName: string
  onUpdate?: () => void
}

export {
  INITIAL_FORM_DATA,
  type CharacterSystemPrompt,
  type PromptFormData,
  type PromptTemplate,
} from '@/lib/ui/character/system-prompts'
