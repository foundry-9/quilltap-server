/**
 * What the LLM Logs card calls each kind of logged call. Shared by React's
 * card (`components/tools/llm-logs-card.tsx`) and the Angular app's.
 *
 * Client-safe.
 *
 * @module lib/llm/log-type-label
 */

const LABELS: Record<string, string> = {
  'CHAT_MESSAGE': 'Chat',
  'TOOL_CONTINUATION': 'Tool',
  'MEMORY_EXTRACTION': 'Memory',
  'TITLE_GENERATION': 'Title',
  'CONTEXT_COMPRESSION': 'Compression',
  'SUMMARIZATION': 'Summary',
  'IMAGE_PROMPT_CRAFTING': 'Image Prompt',
  'CHARACTER_WIZARD': 'Wizard',
  'IMAGE_DESCRIPTION': 'Image Desc',
  'CUSTOM_TOOL_CONSULT': 'Custom Tool',
  'CUSTOM_TOOL_RESEARCH': 'Custom Tool Research',
  'VOICE_REWRITE': 'Voice Rewrite',
  'SCENARIO_BUILDER': 'Scenario Builder',
  'STORYTELLER_BID': 'Storyteller Bid',
  'ATLAS_LORE_DRAFT': 'Atlas Lore Draft',
  'WARDROBE_INSTRUCTION_DESIGN': 'Wardrobe Design',
  'HISTORY': 'History',
}

/** A log type's short name, or the type itself when it has none. */
export function logTypeLabel(type: string): string {
  return LABELS[type] || type
}
