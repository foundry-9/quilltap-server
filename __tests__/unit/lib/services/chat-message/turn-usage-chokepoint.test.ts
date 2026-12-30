/**
 * A message's token counts are the sum of every model call of its turn.
 *
 * Each stage of a turn used to write the counts of its own call over those of
 * the calls before it, so a reply that thought, wrote, ran a tool and wrote
 * again was saved with the counts of its last call alone. `addCallUsage` is
 * the only writer; this fails on the next stage that assigns the counts itself.
 */

import { addCallUsage } from '@/lib/services/chat-message/turn-usage'
import type { StreamingState } from '@/lib/services/chat-message/types'
import { defineFence } from '../../../../helpers/fence'

type Counts = Pick<StreamingState, 'usage' | 'cacheUsage'>

describe('addCallUsage', () => {
  it('adds each call to the calls before it', () => {
    const turn: Counts = { usage: null, cacheUsage: null }
    addCallUsage(turn, { usage: { promptTokens: 1000, completionTokens: 200, totalTokens: 1200 }, cacheUsage: { cacheReadInputTokens: 50 } })
    addCallUsage(turn, { usage: { promptTokens: 1100, completionTokens: 40, totalTokens: 1140 }, cacheUsage: { cacheReadInputTokens: 60 } })

    expect(turn.usage).toEqual({ promptTokens: 2100, completionTokens: 240, totalTokens: 2340 })
    expect(turn.cacheUsage).toEqual({ cacheReadInputTokens: 110 })
  })

  it('keeps the counts when a call reports nothing', () => {
    const turn: Counts = { usage: null, cacheUsage: null }
    addCallUsage(turn, {})
    expect(turn).toEqual({ usage: null, cacheUsage: null })

    addCallUsage(turn, { usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12 } })
    addCallUsage(turn, { usage: null, cacheUsage: null })
    expect(turn.usage).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 })
  })

  it('does not change the object a provider reported', () => {
    const reported = { promptTokens: 10, completionTokens: 2, totalTokens: 12 }
    const turn: Counts = { usage: null, cacheUsage: null }
    addCallUsage(turn, { usage: reported })
    addCallUsage(turn, { usage: reported })
    expect(reported).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 })
  })
})

defineFence({
  name: 'a turn\'s token counts',
  door: 'addCallUsage(streaming, chunk) (lib/services/chat-message/turn-usage.ts), once per finished model call',
  roots: ['lib/services/chat-message'],
  sees: [
    'lib/services/chat-message/primary-stream.service.ts',
    'lib/services/chat-message/native-tool-loop.service.ts',
    'lib/services/chat-message/text-tool-loop.service.ts',
    'lib/services/chat-message/provider-failover.service.ts',
  ],
  find: /\.(?:usage|cacheUsage)\s*=(?![=>])/g,
  allowed: {
    'lib/services/chat-message/turn-usage.ts': { reason: 'the door: adds a call to the counts of the turn', matches: 2 },
  },
  catches: [
    'streaming.usage = chunk.usage || null',
    'state.cacheUsage = chunk.cacheUsage || null',
    'state.usage = null',
  ],
  passes: [
    'addCallUsage(streaming, chunk)',
    'if (streaming.usage === null) return',
    'const { usage, cacheUsage } = streaming',
  ],
})
