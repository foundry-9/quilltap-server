/**
 * How the LLM Inspector names, colours, filters and times the log of model
 * calls.
 *
 * Client-safe.
 *
 * @module lib/ui/salon/llm-inspector
 */

import type { LLMLogListResponse } from '@/lib/api/contract/responses/llm-logs'
import { LLMLogTypeEnum } from '@/lib/schemas/llm-log.types'
import type { LLMLog, LLMLogType } from '@/lib/schemas/types'

// Exhaustive over the log-type enum: a new type does not compile until it has
// a badge and a label here.
export const LOG_TYPE_BADGE_CLASSES: Record<LLMLogType, string> = {
  CHAT_MESSAGE: 'qt-bg-primary/15 qt-text-primary',
  TOOL_CONTINUATION: 'qt-bg-primary/15 qt-text-primary',
  MEMORY_EXTRACTION: 'qt-bg-info/15 qt-text-info',
  TITLE_GENERATION: 'qt-bg-secondary/50 qt-text-secondary',
  SUMMARIZATION: 'qt-bg-secondary/50 qt-text-secondary',
  CONTEXT_COMPRESSION: 'qt-bg-secondary/50 qt-text-secondary',
  SCENE_STATE_TRACKING: 'qt-bg-secondary/50 qt-text-secondary',
  IMAGE_PROMPT_CRAFTING: 'qt-bg-warning/15 qt-text-warning',
  IMAGE_DESCRIPTION: 'qt-bg-warning/15 qt-text-warning',
  APPEARANCE_RESOLUTION: 'qt-bg-warning/15 qt-text-warning',
  IMAGE_GENERATION: 'qt-bg-warning/15 qt-text-warning',
  WARDROBE_IMAGE_ANALYSIS: 'qt-bg-warning/15 qt-text-warning',
  WARDROBE_ITEM_IMAGE: 'qt-bg-warning/15 qt-text-warning',
  INVENTORY_ITEM_IMAGE: 'qt-bg-warning/15 qt-text-warning',
  ATLAS_ENTRY_IMAGE: 'qt-bg-warning/15 qt-text-warning',
  DISGUISE_IMAGE: 'qt-bg-warning/15 qt-text-warning',
  DANGER_CLASSIFICATION: 'qt-bg-destructive/15 qt-text-destructive',
  CHARACTER_WIZARD: 'qt-bg-success/15 qt-text-success',
  AI_IMPORT: 'qt-bg-success/15 qt-text-success',
  CHARACTER_OPTIMIZER: 'qt-bg-success/15 qt-text-success',
  EXTERNAL_PROMPT: 'qt-bg-success/15 qt-text-success',
  AUTO_CONFIGURE: 'qt-bg-success/15 qt-text-success',
  ANSWER_CONFIRMATION: 'qt-bg-info/15 qt-text-info',
  CUSTOM_TOOL_CONSULT: 'qt-bg-info/15 qt-text-info',
  CUSTOM_TOOL_RESEARCH: 'qt-bg-info/15 qt-text-info',
  VOICE_REWRITE: 'qt-bg-info/15 qt-text-info',
  SCENARIO_BUILDER: 'qt-bg-info/15 qt-text-info',
  STORYTELLER_BID: 'qt-bg-primary/15 qt-text-primary',
  ATLAS_LORE_DRAFT: 'qt-bg-info/15 qt-text-info',
  WARDROBE_INSTRUCTION_DESIGN: 'qt-bg-info/15 qt-text-info',
  HISTORY: 'qt-bg-secondary/50 qt-text-secondary',
}

export const LOG_TYPE_LABELS: Record<LLMLogType, string> = {
  CHAT_MESSAGE: 'Chat',
  TOOL_CONTINUATION: 'Tool',
  MEMORY_EXTRACTION: 'Memory',
  TITLE_GENERATION: 'Title',
  SUMMARIZATION: 'Summary',
  CONTEXT_COMPRESSION: 'Compress',
  SCENE_STATE_TRACKING: 'Scene',
  IMAGE_PROMPT_CRAFTING: 'Img Prompt',
  IMAGE_DESCRIPTION: 'Img Desc',
  APPEARANCE_RESOLUTION: 'Appearance',
  IMAGE_GENERATION: 'Image',
  WARDROBE_IMAGE_ANALYSIS: 'Wardrobe Scan',
  WARDROBE_ITEM_IMAGE: 'Wardrobe Img',
  INVENTORY_ITEM_IMAGE: 'Inventory Img',
  ATLAS_ENTRY_IMAGE: 'Atlas Img',
  DISGUISE_IMAGE: 'Disguise Img',
  DANGER_CLASSIFICATION: 'Safety',
  CHARACTER_WIZARD: 'Wizard',
  AI_IMPORT: 'Import',
  CHARACTER_OPTIMIZER: 'Optimizer',
  EXTERNAL_PROMPT: 'Ext Prompt',
  AUTO_CONFIGURE: 'Auto-Config',
  ANSWER_CONFIRMATION: 'Confirm',
  CUSTOM_TOOL_CONSULT: 'Consult',
  CUSTOM_TOOL_RESEARCH: 'Research',
  VOICE_REWRITE: 'Voice',
  SCENARIO_BUILDER: 'Scenario',
  STORYTELLER_BID: 'Bid',
  ATLAS_LORE_DRAFT: 'Atlas',
  WARDROBE_INSTRUCTION_DESIGN: 'Wardrobe',
  HISTORY: 'History',
}

export function formatLogTokens(log: LLMLog): string {
  if (!log.usage) return ''
  return `${log.usage.promptTokens.toLocaleString()} \u2192 ${log.usage.completionTokens.toLocaleString()}`
}

export function formatLogDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return ''
  return `${(ms / 1000).toFixed(1)}s`
}

export function formatLogTime(ts: string | Date): string {
  const d = new Date(ts)
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

/** UI truncation threshold for display (full content is stored in DB) */
export const UI_TRUNCATE_LENGTH = 500

export type LogFilter = 'all' | 'chat' | 'storyteller' | 'memory' | 'system' | 'image' | 'safety' | 'other'

const NAMED_FILTER_GROUPS = {
  chat: ['CHAT_MESSAGE', 'TOOL_CONTINUATION'],
  // Bids, plus every call a round ran (matched on storytellerRoundId below)
  storyteller: ['STORYTELLER_BID'],
  memory: ['MEMORY_EXTRACTION'],
  system: ['TITLE_GENERATION', 'SUMMARIZATION', 'CONTEXT_COMPRESSION', 'SCENE_STATE_TRACKING', 'HISTORY'],
  image: [
    'IMAGE_PROMPT_CRAFTING',
    'IMAGE_DESCRIPTION',
    'APPEARANCE_RESOLUTION',
    'IMAGE_GENERATION',
    'WARDROBE_IMAGE_ANALYSIS',
    'WARDROBE_ITEM_IMAGE',
    'INVENTORY_ITEM_IMAGE',
    'ATLAS_ENTRY_IMAGE',
    'DISGUISE_IMAGE',
  ],
  safety: ['DANGER_CLASSIFICATION'],
} satisfies Record<Exclude<LogFilter, 'all' | 'other'>, LLMLogType[]>

// "Other" is everything no named group claims — derived, so a new log type is
// never reachable only through "All".
const CLAIMED_TYPES = new Set<LLMLogType>(Object.values(NAMED_FILTER_GROUPS).flat())

const FILTER_GROUPS: Record<LogFilter, LLMLogType[] | null> = {
  all: null,
  ...NAMED_FILTER_GROUPS,
  other: LLMLogTypeEnum.options.filter(type => !CLAIMED_TYPES.has(type)),
}

export const LOG_FILTER_LABELS: Record<LogFilter, string> = {
  all: 'All',
  chat: 'Chat Messages',
  storyteller: 'Storyteller Rounds',
  memory: 'Memory',
  system: 'System Ops',
  image: 'Image',
  safety: 'Safety',
  other: 'Other',
}

/**
 * Where the page after this one begins, or undefined when this is the last. It
 * goes by the limit and not by the rows on the page: the server leaves out a
 * row that is damaged, so a page can hold fewer rows than its limit.
 */
export function nextLogOffset(page: Pick<LLMLogListResponse, 'offset' | 'limit' | 'total'>): number | undefined {
  const next = page.offset + page.limit
  return next < page.total ? next : undefined
}

/** The logs a filter shows, in the order given. */
export function filterLogs(logs: LLMLog[], filter: LogFilter): LLMLog[] {
  const types = FILTER_GROUPS[filter]
  if (!types) return logs
  if (filter === 'storyteller') {
    // A round as one group: its bids and its speaking turns, in round order
    return logs.filter(log => types.includes(log.type) || !!log.storytellerRoundId)
  }
  return logs.filter(log => types.includes(log.type))
}
