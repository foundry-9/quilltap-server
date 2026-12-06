/**
 * A line carries the name it was spoken under (disguises, rule 1), in every
 * cheap-LLM transcript built from `ChatMessage`: the visible-conversation
 * producer carries each row's `createdAt` beside its seat, so the scene
 * tracker and the title pass — room artefacts every seat later reads — label a
 * line spoken under a disguise since taken off by the disguise, not by the
 * wearer's own name.
 */

import { extractRoomConversation, toVisibleConversationMessage } from '@/lib/memory/cheap-llm-tasks/chat-tasks'
import { titleChat } from '@/lib/memory/cheap-llm-tasks/chat-tasks'
import { updateSceneState } from '@/lib/memory/cheap-llm-tasks/image-scene-tasks'
import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution'
import { buildConversationMessages } from '@/lib/services/chat-message/context-builder.service'
import { SpeakerNameBook } from '@/lib/chat/speaker-name-book'
import { renderLabelledTranscript } from '@/lib/chat/speaker-names'

jest.mock('@/lib/memory/cheap-llm-tasks/core-execution', () => ({
  executeCheapLLMTask: jest.fn(),
}))

const SELECTION = { provider: 'openai', modelName: 'm', connectionProfileId: 'p1', isLocal: false } as never

// Mara went by "Captain Ashby Vane" from 10:00 to 11:00, and by her own name since.
const own = new Map([['seat-m', 'Mara'], ['seat-u', 'Pip']])
const names = new SpeakerNameBook(own, own, new Map([
  ['seat-m', [{ from: '2026-12-02T10:00:00.000Z', to: '2026-12-02T11:00:00.000Z', name: 'Captain Ashby Vane' }]],
]))

const events = [
  { type: 'message', role: 'ASSISTANT', participantId: 'seat-m', content: 'Fair winds, landsman.', createdAt: '2026-12-02T10:30:00.000Z' },
  { type: 'message', role: 'USER', participantId: 'seat-u', content: 'And to you, Captain.', createdAt: '2026-12-02T10:40:00.000Z' },
  { type: 'message', role: 'ASSISTANT', participantId: 'seat-m', content: 'It was me all along.', createdAt: '2026-12-02T11:30:00.000Z' },
]

function userContent(): string {
  const messages = jest.mocked(executeCheapLLMTask).mock.calls[0][1] as Array<{ role: string; content: string }>
  return messages.filter(m => m.role === 'user').map(m => m.content).join('\n')
}

beforeEach(() => {
  jest.mocked(executeCheapLLMTask).mockReset()
  jest.mocked(executeCheapLLMTask).mockResolvedValue({ success: true, result: {} } as never)
})

describe('the visible conversation carries when each line was spoken', () => {
  it('keeps createdAt beside the seat', () => {
    expect(toVisibleConversationMessage(events[0])).toEqual({
      role: 'assistant',
      content: 'Fair winds, landsman.',
      participantId: 'seat-m',
      createdAt: '2026-12-02T10:30:00.000Z',
    })
  })

  it('labels each line by the name in force when it was spoken', () => {
    const text = renderLabelledTranscript(extractRoomConversation(events), names)
    expect(text).toContain('Captain Ashby Vane: Fair winds, landsman.')
    expect(text).toContain('Mara: It was me all along.')
    expect(text).not.toContain('Mara: Fair winds')
  })

  it('adds no date stamp a caller did not ask for', () => {
    expect(renderLabelledTranscript(extractRoomConversation(events), names)).not.toMatch(/\[2026-12-02\]/)
  })

  it('carries createdAt through the turn context rows', () => {
    const { conversationMessages } = buildConversationMessages(events, true)
    expect(conversationMessages[0].createdAt).toBe('2026-12-02T10:30:00.000Z')
  })
})

describe('room artefacts', () => {
  it('the scene tracker reads the disguise’s lines under the disguise’s name', async () => {
    await updateSceneState(
      {
        previousSceneState: null,
        characters: [{ characterId: 'char-m', characterName: 'Mara', physicalDescription: null, clothingDescription: null }],
        recentMessages: extractRoomConversation(events),
        messageCount: 3,
        speakerNames: names,
      } as never,
      SELECTION,
      'user-1',
    )
    expect(userContent()).toContain('Captain Ashby Vane: Fair winds, landsman.')
    expect(userContent()).not.toContain('Mara: Fair winds')
  })

  it('the title pass reads the disguise’s lines under the disguise’s name', async () => {
    await titleChat(extractRoomConversation(events), undefined, SELECTION, 'user-1', 'chat-1', names)
    expect(userContent()).toContain('Captain Ashby Vane: Fair winds, landsman.')
    expect(userContent()).not.toContain('Mara: Fair winds')
  })
})
