/** A prompt template, as `GET /api/v1/prompt-templates` lists it. */
export interface PromptTemplate {
  id: string;
  name: string;
  content: string;
  description: string | null;
  isBuiltIn: boolean;
  category: string | null;
  modelHint: string | null;
}

/** What the editor writes. */
export interface PromptForm {
  name: string;
  content: string;
  description: string;
}

export const EMPTY_PROMPT: PromptForm = { name: '', content: '', description: '' };
