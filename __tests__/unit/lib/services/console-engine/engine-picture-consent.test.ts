/**
 * The console engine passes the describer's single-attempt option only for a
 * persona that asks before a picture goes to a describer (`pictureConsent`,
 * Calliope; #657), with the picture gate's descriptions for reuse. Any other
 * persona's pictures are described as the Salon's are, with the full chain.
 */

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(async () => ({})),
}))
jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresApiKey: jest.fn().mockReturnValue(false),
  acceptsApiKey: jest.fn().mockReturnValue(false),
}))
jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  buildTools: jest.fn(),
  streamMessage: jest.fn(),
  encodeContentChunk: jest.fn(() => new Uint8Array()),
  encodeReasoningChunk: jest.fn(() => new Uint8Array()),
  encodeDoneEvent: jest.fn(() => new Uint8Array()),
  encodeErrorEvent: jest.fn(() => new Uint8Array()),
  safeEnqueue: (controller: ReadableStreamDefaultController<Uint8Array>, data: Uint8Array) => {
    try { controller.enqueue(data); return true } catch { return false }
  },
  safeClose: (controller: ReadableStreamDefaultController<Uint8Array>) => {
    try { controller.close() } catch { /* already closed */ }
  },
}))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: jest.fn(),
  saveToolMessages: jest.fn(),
  detectToolCallsInResponse: jest.fn(() => []),
}))
jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerContextSummaryCheck: jest.fn(),
  triggerTurnMemoryExtraction: jest.fn(),
}))
jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn(async () => ({ cost: 0, source: 'fallback' })),
}))
jest.mock('@/lib/services/console-engine/turn-attachments', () => ({
  loadConsoleTurnAttachments: jest.fn(),
  composeAttachmentContent: jest.fn((content: string) => content),
}))
jest.mock('@/lib/chat/image-transport-budget', () => ({
  applyImageTransportBudget: jest.fn(async (messages: unknown[]) => ({ messages, report: {} })),
}))

import { CURRENT_PICTURE_OVER_BUDGET_NOTE, EARLIER_PICTURE_NOTE, runConsoleTurn } from '@/lib/services/console-engine/engine'
import type { ConsolePersona } from '@/lib/services/console-engine/persona'
import { buildTools, streamMessage } from '@/lib/services/chat-message/streaming.service'
import { loadConsoleTurnAttachments } from '@/lib/services/console-engine/turn-attachments'
import { applyImageTransportBudget } from '@/lib/chat/image-transport-budget'
import type { FallbackResult } from '@/lib/chat/file-attachment-fallback'

const PROFILE = { id: 'conn-1', provider: 'OLLAMA', modelName: 'local-model', allowToolUse: true, apiKeyId: 'key-1' }

function persona(pictureConsent: boolean): ConsolePersona {
  return {
    chatType: 'calliope',
    label: 'Test Muse',
    surface: 'test-muse',
    attachmentFolder: 'Muse',
    pictureConsent,
    defaultConnectionProfile: async () => PROFILE as never,
    maxAgentTurns: async () => 3,
    planTurn: () => ({ effectCeiling: 'read', agentKind: 'research', stuckNudge: 'stop' }),
    buildTools: async () => ({ tools: [], modelSupportsNativeTools: false, useNativeWebSearch: false }) as never,
    textBlockToolOptions: () => ({}) as never,
    toolContext: () => ({}),
    buildSystemPrompt: async () => 'SYSTEM',
    salvageMessage: () => 'salvaged',
    finishAnswer: ({ text }) => ({ content: text }),
  } as ConsolePersona
}

function repos() {
  const messages: Array<Record<string, unknown>> = []
  return {
    chats: {
      findById: jest.fn(async () => ({ id: 'chat-1', chatType: 'calliope', consoleConnectionProfileId: 'conn-1', participants: [] })),
      addMessage: jest.fn(async (_id: string, m: Record<string, unknown>) => { messages.push(m) }),
      getMessages: jest.fn(async () => messages),
    },
    connections: {
      findById: jest.fn(async () => PROFILE),
      findApiKeyById: jest.fn(async () => ({ id: 'key-1', key_value: 'sk-test' })),
    },
  }
}

async function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  while (!(await reader.read()).done) { /* drain */ }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(buildTools).mockResolvedValue({ tools: [], modelSupportsNativeTools: false, useNativeWebSearch: false } as never)
  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'A reply.' }
    yield { done: true, rawResponse: { finishReason: 'stop' } }
  } as never)
  jest.mocked(loadConsoleTurnAttachments).mockImplementation(async ({ currentMessageId }) =>
    new Map([[currentMessageId, { attachments: [{ id: 'pic-1', mimeType: 'image/webp' }], prefix: '', addressLines: [] }]]))
})

it('a pictureConsent persona asks the describer once and reuses the gate\'s descriptions', async () => {
  const described = new Map<string, FallbackResult>([['pic-1', { type: 'image_description', imageDescription: 'a card' }]])
  await drain(await runConsoleTurn(persona(true), repos() as never, 'chat-1', 'u1', { content: 'see', fileIds: ['pic-1'], describedPictures: described }))
  expect(applyImageTransportBudget).toHaveBeenCalledTimes(1)
  const options = jest.mocked(applyImageTransportBudget).mock.calls[0][2].describeOptions
  expect(options).toMatchObject({ chatId: 'chat-1', singleAttempt: { tried: [] } })
  expect(options?.described?.get('pic-1')).toBe(described.get('pic-1'))
})

it('never puts a picture from an earlier message to a describer again', async () => {
  jest.mocked(loadConsoleTurnAttachments).mockImplementation(async ({ currentMessageId }) =>
    new Map([
      ['earlier-message', { attachments: [{ id: 'old-pic', filename: 'old.webp', mimeType: 'image/webp' }], prefix: '', addressLines: [] }],
      [currentMessageId, { attachments: [{ id: 'pic-1', mimeType: 'image/webp' }], prefix: '', addressLines: [] }],
    ]))
  await drain(await runConsoleTurn(persona(true), repos() as never, 'chat-1', 'u1', { content: 'again', fileIds: ['pic-1'], describedPictures: new Map() }))
  const described = jest.mocked(applyImageTransportBudget).mock.calls[0][2].describeOptions?.described
  expect(described?.get('old-pic')).toEqual({
    type: 'unsupported',
    error: EARLIER_PICTURE_NOTE,
    processingMetadata: { originalFilename: 'old.webp', originalMimeType: 'image/webp' },
  })
})

it('notes, never describes, a picture on this message the gate left alone (a seeing model over the budget, #679)', async () => {
  jest.mocked(loadConsoleTurnAttachments).mockImplementation(async ({ currentMessageId }) =>
    new Map([[currentMessageId, {
      attachments: [
        { id: 'pic-1', filename: 'one.webp', mimeType: 'image/webp' },
        { id: 'pic-5', filename: 'five.webp', mimeType: 'image/webp' },
      ],
      prefix: '',
      addressLines: [],
    }]]))
  const gate = new Map<string, FallbackResult>([['pic-1', { type: 'image_description', imageDescription: 'a card' }]])
  await drain(await runConsoleTurn(persona(true), repos() as never, 'chat-1', 'u1', { content: 'see', fileIds: ['pic-1', 'pic-5'], describedPictures: gate }))
  const described = jest.mocked(applyImageTransportBudget).mock.calls[0][2].describeOptions?.described
  expect(described?.get('pic-1')).toBe(gate.get('pic-1'))
  expect(described?.get('pic-5')).toEqual({
    type: 'unsupported',
    error: CURRENT_PICTURE_OVER_BUDGET_NOTE,
    processingMetadata: { originalFilename: 'five.webp', originalMimeType: 'image/webp' },
  })
})

it('any other persona describes as the Salon does, with the full chain', async () => {
  await drain(await runConsoleTurn(persona(false), repos() as never, 'chat-1', 'u1', { content: 'see', fileIds: ['pic-1'] }))
  expect(jest.mocked(applyImageTransportBudget).mock.calls[0][2].describeOptions).toEqual({ chatId: 'chat-1' })
})
