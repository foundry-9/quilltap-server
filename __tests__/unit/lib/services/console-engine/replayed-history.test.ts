/**
 * The door for a stored tool conversation sent to a model again
 * (`lib/services/console-engine/replayed-history.ts`; refactor 5.1, S12.P4):
 * the consoles and the help chat both go through it.
 */

import { replayStoredHistory } from '@/lib/services/console-engine/replayed-history'
import { defineFence } from '../../../../helpers/fence'

const row = (id: string, role: string, content: string) => ({ type: 'message', id, role, content })
const toolRow = (id: string, result: string) =>
  row(id, 'TOOL', JSON.stringify({ toolName: 'help_search', success: true, result, arguments: { query: 'lamps' } }))

describe('replayStoredHistory', () => {
  it('sends a tool result as text and leaves out the assistant row that said nothing', () => {
    const rows = [
      row('u1', 'USER', 'Who trims the lamps?'),
      row('a1', 'ASSISTANT', ' \n'),
      toolRow('t1', 'Percival does.'),
      row('a2', 'ASSISTANT', 'Percival.'),
    ]
    expect(replayStoredHistory(rows, { toolResultVerbatimTurns: 0 })).toEqual([
      { role: 'user', content: 'Who trims the lamps?', id: 'u1' },
      { role: 'user', content: '[Tool Result: help_search]\nPercival does.', id: 't1' },
      { role: 'assistant', content: 'Percival.', id: 'a2' },
    ])
  })

  it('keeps an operator row with no words, for a console that puts its files there', () => {
    expect(replayStoredHistory([row('u1', 'USER', '')], { toolResultVerbatimTurns: 0 })).toEqual([
      { role: 'user', content: '', id: 'u1' },
    ])
  })

  it('leaves out events, system rows and a tool row that cannot be read', () => {
    const rows = [{ type: 'context-summary', id: 'e1' }, row('s1', 'SYSTEM', 'Hush.'), row('t1', 'TOOL', 'not JSON')]
    expect(replayStoredHistory(rows, { toolResultVerbatimTurns: 0 })).toEqual([])
    expect(replayStoredHistory([], { toolResultVerbatimTurns: 0 })).toEqual([])
  })
})

defineFence({
  name: 'a tool message built by hand',
  door: 'replayStoredHistory (lib/services/console-engine/replayed-history.ts) for stored rows, buildToolResultMessages (lib/services/chat-message/tool-call-threading.ts) for a call just run',
  roots: ['lib/services', 'lib/chat', 'lib/llm', 'lib/research'],
  sees: ['lib/services/help-chat/orchestrator.service.ts', 'lib/services/console-engine/engine.ts'],
  find: /\brole:\s*['"]tool['"]\s*(?:as const\s*)?[,}]/,
  allowed: {
    'lib/services/chat-message/tool-call-threading.ts': 'the door for a call just run, which pairs each result with its call id',
  },
  catches: ["messages.push({ role: 'tool', content: row.content })", "return { content, role: 'tool' as const }"],
  passes: ['messages.push(...buildToolResultMessages(results))', "const role: 'user' | 'assistant' | 'tool' = 'tool'"],
})
