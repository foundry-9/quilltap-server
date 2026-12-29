/**
 * The door for a stored tool conversation sent to a model again
 * (`lib/services/console-engine/replayed-history.ts`; refactor 5.1, S12.P4):
 * the consoles and the help chat both go through it.
 */

import { DEFAULT_TOOL_RESULT_VERBATIM_TURNS } from '@/lib/schemas/profile.types'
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

  it("reads a chat of several characters from one seat: the others' rows are user messages under their names", () => {
    const by = (participantId: string, id: string, role: string, content: string) => ({ ...row(id, role, content), participantId })
    const rows = [
      row('u1', 'USER', 'Who trims the lamps?'),
      by('p1', 'a1', 'ASSISTANT', ''),
      toolRow('t1', 'Percival does.'),
      by('p1', 'a2', 'ASSISTANT', 'Percival.'),
      by('p2', 'a3', 'ASSISTANT', 'As she says.'),
      by('p-gone', 'a4', 'ASSISTANT', 'I once did.'),
    ]
    const names = new Map([['p1', 'Harriet'], ['p2', 'Ottoline']])
    expect(replayStoredHistory(rows, { toolResultVerbatimTurns: 0 }, { participantId: 'p2', names })).toEqual([
      { role: 'user', content: 'Who trims the lamps?', id: 'u1' },
      { role: 'user', content: '[Tool Result: help_search]\nPercival does.', id: 't1' },
      { role: 'user', content: '[Harriet] Percival.', id: 'a2' },
      { role: 'assistant', content: 'As she says.', id: 'a3' },
      { role: 'user', content: '[Character] I once did.', id: 'a4' },
    ])
  })

  /** One question, answered after a tool step for each result; `said` is each step's prose. */
  const answeredAfter = (question: number, results: string[], said = '') => [
    row(`u${question}`, 'USER', `Question ${question}`),
    ...results.flatMap((result, i) => [row(`s${question}-${i}`, 'ASSISTANT', said), toolRow(`t${question}-${i}`, result)]),
    row(`a${question}`, 'ASSISTANT', `Answer ${question}`),
  ]
  const resultsSent = (rows: Parameters<typeof replayStoredHistory>[0]) =>
    replayStoredHistory(rows, { toolResultVerbatimTurns: DEFAULT_TOOL_RESULT_VERBATIM_TURNS }).filter((m) => m.id?.startsWith('t')).map((m) => m.content)
  const inFull = (result: string) => `[Tool Result: help_search]\n${result}`

  // A silent step is no answer, so it must not make the results beside it older (L379).
  it('sends every result of a question answered after three silent tool steps in full with the next question', () => {
    const rows = [...answeredAfter(1, ['Percival does.', 'At dusk.', 'With shears.']), row('u2', 'USER', 'And why?')]
    expect(resultsSent(rows)).toEqual(['Percival does.', 'At dusk.', 'With shears.'].map(inFull))
  })

  it('still shortens a result that is older than the limit in answers', () => {
    const rows = [1, 2, 3].flatMap((n) => answeredAfter(n, [`Found ${n}`]))
    const [oldest, ...rest] = resultsSent(rows)
    expect(oldest).not.toContain('Found 1')
    expect(rest).toEqual(['Found 2', 'Found 3'].map(inFull))
  })

  it('counts a tool step that carries prose as an answer', () => {
    const [oldest] = resultsSent(answeredAfter(1, ['Percival does.', 'At dusk.', 'With shears.'], 'Let me look.'))
    expect(oldest).not.toContain('Percival does.')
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
