/**
 * Whose a character's tool result is: private unless the tool is named public,
 * for rows saved now and for the unmarked ones an older version left.
 */

import { filterWhisperMessages } from '@/lib/chat/context/message-attribution'
import { buildConversationMessages, seatReadableRows } from '@/lib/services/chat-message/context-builder.service'
import { BUILT_IN_TOOL_EFFECTS } from '@/lib/tools/effects'
import { isUnmarkedPrivateToolRow, toolResultAudience } from '@/lib/tools/tool-result-audience'

const CALLER = 'seat-bertie'
const PEER = 'seat-honoria'

function toolRow(toolName: string, over: Record<string, unknown> = {}, args: unknown = {}) {
  return {
    type: 'message',
    id: `row-${toolName}`,
    role: 'TOOL',
    participantId: CALLER as string | null,
    targetParticipantIds: null as string[] | null,
    createdAt: '2026-01-01T10:00:00.000Z',
    content: JSON.stringify({ toolName, result: `${toolName} result`, arguments: args }),
    ...over,
  }
}

describe('toolResultAudience', () => {
  it('names every public built-in tool here, so a new one is a decision', () => {
    const open = Object.keys(BUILT_IN_TOOL_EFFECTS).filter(name => toolResultAudience(name) === 'public').sort()
    expect(open).toEqual(['generate_image', 'rng', 'search_web', 'show_image', 'terminal_list', 'terminal_read'])
  })

  it('takes a tool it does not know as private', () => {
    expect(toolResultAudience('some_mcp_tool')).toBe('private')
  })

  it('keeps the group tier of state from the room, and a merged fetch that includes it', () => {
    expect(toolResultAudience('state', { operation: 'set', path: 'hp', value: 5 })).toBe('public')
    expect(toolResultAudience('state', { operation: 'fetch', context: 'project' })).toBe('public')
    expect(toolResultAudience('state', { operation: 'fetch' })).toBe('private')
    expect(toolResultAudience('state', { operation: 'set', context: 'group' })).toBe('private')
  })
})

describe('rows saved with no targets by an older version', () => {
  const words = 'Meet me by the sundial.'
  const whisper = toolRow('whisper', {}, { target: 'Jeeves', message: words })

  it('keeps a whisper call from the seats it was not for, and gives the caller its own', () => {
    expect(filterWhisperMessages([whisper], PEER)).toEqual([])
    expect(filterWhisperMessages([whisper], CALLER)).toEqual([whisper])
  })

  it('never puts the words of an aged whisper call in a peer\'s history', () => {
    const replies = ['a', 'b', 'c', 'd'].map(id => ({ type: 'message', id, role: 'ASSISTANT', content: 'Quite.', participantId: CALLER, targetParticipantIds: null }))
    const sent = (seat: string) => JSON.stringify(buildConversationMessages(seatReadableRows([whisper, ...replies], seat), true))
    expect(sent(PEER)).not.toContain(words)
    expect(sent(CALLER)).toContain(words)
  })

  it('leaves public tools, shared vault reads and the operator\'s own runs to the room', () => {
    const rows = [
      toolRow('curl'),
      toolRow('doc_read_file'),
      toolRow('self_inventory', { participantId: null, systemSender: 'prospero' }),
    ]
    expect(filterWhisperMessages(rows, PEER)).toEqual(rows)
  })

  it('takes a row it cannot read as private', () => {
    expect(isUnmarkedPrivateToolRow(toolRow('curl', { content: '{broken' }))).toBe(true)
    expect(isUnmarkedPrivateToolRow(toolRow('curl', { content: 'null' }))).toBe(true)
  })
})

describe('whose result it was', () => {
  const names = new Map([[CALLER, 'Bertie [the Bold]'], [PEER, 'Honoria']])
  const framed = (seat: string, over = {}) =>
    buildConversationMessages([toolRow('curl', over)], true, 3, { participantId: seat, names }).messagesWithParticipants![0].content

  it('names the other character who ran it, with nothing that ends the frame early', () => {
    expect(framed(PEER)).toBe('[Tool Result: curl, run by Bertie the Bold]\ncurl result')
  })

  it('leaves the reader\'s own result, and one with no seat, as they were', () => {
    expect(framed(CALLER)).toBe('[Tool Result: curl]\ncurl result')
    expect(framed(PEER, { participantId: null })).toBe('[Tool Result: curl]\ncurl result')
  })
})
