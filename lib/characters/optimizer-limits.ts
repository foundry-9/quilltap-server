/**
 * Limits shared by the Character Optimizer's server side (request schema,
 * suggestion clean-up) and its dialog (preflight form, suggestion editor). Client-safe: no server imports.
 */

import { PHYSICAL_PROMPT_LIMITS, type PhysicalPromptField } from '@/lib/characters/physical-description-limits';

/** Longest author's-instructions text a refinement run accepts. */
export const OPTIMIZER_INSTRUCTIONS_MAX_LENGTH = 8000;

/**
 * The most characters a suggestion's text may have, or null when its field has
 * no cap. Only the physical description's image prompts have one; the
 * sub-field rides on `subId`.
 */
export function suggestionTextLimit(suggestion: { field: string; subId?: string }): number | null {
  const { field, subId } = suggestion;
  if (field !== 'physicalDescription' || !subId || !Object.hasOwn(PHYSICAL_PROMPT_LIMITS, subId)) return null;
  return PHYSICAL_PROMPT_LIMITS[subId as PhysicalPromptField];
}
