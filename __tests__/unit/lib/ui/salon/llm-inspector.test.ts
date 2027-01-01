/** How the LLM Inspector names, filters and times the log of model calls. */

import {
  LOG_FILTER_LABELS,
  LOG_TYPE_BADGE_CLASSES,
  LOG_TYPE_LABELS,
  filterLogs,
  formatLogDuration,
  formatLogTime,
  formatLogTokens,
  nextLogOffset,
  type LogFilter,
} from '@/lib/ui/salon/llm-inspector'
import { LLMLogTypeEnum } from '@/lib/schemas/llm-log.types'

const log = (type: string, storytellerRoundId?: string) => ({ type, storytellerRoundId }) as never
const all = LLMLogTypeEnum.options.map((type) => log(type))
const types = (filter: LogFilter, logs = all) => filterLogs(logs, filter).map((l) => l.type)

describe('LLM inspector', () => {
  it.each([
    { offset: 0, total: 1200, next: 500 },
    { offset: 500, total: 1200, next: 1000 },
    { offset: 1000, total: 1200, next: undefined },
    { offset: 0, total: 501, next: 500 },
    { offset: 0, total: 500, next: undefined },
    { offset: 0, total: 0, next: undefined },
  ])('reads on from $next after the page at $offset of $total', ({ offset, total, next }) => {
    expect(nextLogOffset({ offset, limit: 500, total })).toBe(next)
  })

  it('writes tokens in and out, or nothing', () => {
    expect(formatLogTokens({ usage: { promptTokens: 1200, completionTokens: 34 } } as never)).toBe(
      `${(1200).toLocaleString()} → 34`,
    )
    expect(formatLogTokens({ usage: null } as never)).toBe('')
  })

  it('writes a duration in seconds, or nothing', () => {
    expect(formatLogDuration(1540)).toBe('1.5s')
    expect(formatLogDuration(0)).toBe('0.0s')
    expect(formatLogDuration(null)).toBe('')
    expect(formatLogDuration(undefined)).toBe('')
  })

  it('writes the time of day to the second', () => {
    const at = '2026-03-01T09:05:07.000Z'
    const words = new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    expect(formatLogTime(at)).toBe(words)
    expect(formatLogTime(new Date(at))).toBe(words)
    expect(words).toMatch(/09:05:07/)
  })

  it('has a badge and label for every log type', () => {
    for (const type of LLMLogTypeEnum.options) {
      expect(LOG_TYPE_LABELS[type]).toBeTruthy()
      expect(LOG_TYPE_BADGE_CLASSES[type]).toMatch(/-bg-[a-z]+\/\d+ .+-text-[a-z]+$/)
    }
    expect(LOG_FILTER_LABELS.storyteller).toBe('Storyteller Rounds')
  })

  it('shows each named group', () => {
    expect(types('all')).toEqual(LLMLogTypeEnum.options)
    expect(types('chat')).toEqual(['CHAT_MESSAGE', 'TOOL_CONTINUATION'])
    expect(types('memory')).toEqual(['MEMORY_EXTRACTION'])
    expect(types('safety')).toEqual(['DANGER_CLASSIFICATION'])
    expect(types('system').sort()).toEqual(
      ['CONTEXT_COMPRESSION', 'HISTORY', 'SCENE_STATE_TRACKING', 'SUMMARIZATION', 'TITLE_GENERATION'],
    )
    expect(types('image').sort()).toEqual([
      'APPEARANCE_RESOLUTION',
      'ATLAS_ENTRY_IMAGE',
      'DISGUISE_IMAGE',
      'IMAGE_DESCRIPTION',
      'IMAGE_GENERATION',
      'IMAGE_PROMPT_CRAFTING',
      'INVENTORY_ITEM_IMAGE',
      'WARDROBE_IMAGE_ANALYSIS',
      'WARDROBE_ITEM_IMAGE',
    ])
  })

  it('keeps every unclaimed type under Other', () => {
    const named: LogFilter[] = ['chat', 'storyteller', 'memory', 'system', 'image', 'safety']
    const claimed = named.flatMap((f) => types(f))
    expect([...claimed, ...types('other')].sort()).toEqual([...LLMLogTypeEnum.options].sort())
    expect(types('other')).toContain('AUTO_CONFIGURE')
  })

  it('shows a whole storyteller round: its bids and its speaking turns, in order', () => {
    const logs = [log('CHAT_MESSAGE', 'round-1'), log('CHAT_MESSAGE'), log('STORYTELLER_BID'), log('MEMORY_EXTRACTION', 'round-1')]
    expect(filterLogs(logs, 'storyteller')).toEqual([logs[0], logs[2], logs[3]])
  })
})
