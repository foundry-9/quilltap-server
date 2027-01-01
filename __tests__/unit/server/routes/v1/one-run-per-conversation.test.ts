/**
 * One run at a time in a conversation: a read says whether a reply is being
 * written, a send that would start a second run beside it is refused, what
 * waits its turn is not, and the end of a run is announced.
 */

const handleSendMessage = jest.fn()
const handleBrahmaConsoleMessage = jest.fn()
const handleCalliopeMessage = jest.fn()
const handleHelpChatMessage = jest.fn()
const gateConsolePictures = jest.fn()
const planStorytellerRun = jest.fn()
const runStorytellerRound = jest.fn()
const publishRealtime = jest.fn()
const regenerateMessageAsSwipe = jest.fn()

jest.mock('@/lib/api/middleware', () => {
  const ctx = () => (globalThis as any).__ctx
  return {
    ...jest.requireActual('@/lib/api/middleware/actions'),
    createContextHandler: (handler: (...args: unknown[]) => Promise<Response>) => async (req: Request) => handler(req, ctx()),
    createContextParamsHandler: (handler: (...args: unknown[]) => Promise<Response>) =>
      async (req: Request, { params }: { params: Promise<unknown> }) => handler(req, ctx(), await params),
  }
})
jest.mock('@/lib/services/chat-message', () => ({
  ...jest.requireActual('@/lib/services/chat-message/request-helpers'),
  ...jest.requireActual('@/lib/services/chat-message/orchestrator.service'),
  ...jest.requireActual('@/lib/services/chat-message/regenerate-swipe-stream'),
  handleSendMessage: (...args: unknown[]) => handleSendMessage(...args),
}))
jest.mock('@/lib/services/chat-message/regenerate-swipe.service', () => ({
  ...jest.requireActual('@/lib/services/chat-message/regenerate-swipe.service'),
  regenerateMessageAsSwipe: (...args: unknown[]) => regenerateMessageAsSwipe(...args),
}))
jest.mock('@/lib/services/dangerous-content/retry-uncensored', () => ({
  ...jest.requireActual('@/lib/services/dangerous-content/retry-uncensored'),
  resolveTextRetryUnderstudy: async () => ({ ok: true, understudy: { profile: { id: 'p', name: 'Back Room', provider: 'OPENROUTER', modelName: 'm' }, apiKey: '' } }),
}))
jest.mock('@/lib/services/brahma-console/orchestrator.service', () => ({
  ...jest.requireActual('@/lib/services/brahma-console/orchestrator.service'),
  handleBrahmaConsoleMessage: (...args: unknown[]) => handleBrahmaConsoleMessage(...args),
}))
jest.mock('@/lib/services/calliope/persona', () => ({
  ...jest.requireActual('@/lib/services/calliope/persona'),
  handleCalliopeMessage: (...args: unknown[]) => handleCalliopeMessage(...args),
}))
jest.mock('@/lib/services/console-engine/picture-gate', () => ({ gateConsolePictures: (...args: unknown[]) => gateConsolePictures(...args) }))
jest.mock('@/lib/services/help-chat/orchestrator.service', () => ({ handleHelpChatMessage: (...args: unknown[]) => handleHelpChatMessage(...args) }))
jest.mock('@/lib/storyteller/round.service', () => ({
  ...jest.requireActual('@/lib/storyteller/round.service'),
  planStorytellerRun: (...args: unknown[]) => planStorytellerRun(...args),
  runStorytellerRound: (...args: unknown[]) => runStorytellerRound(...args),
}))
jest.mock('@/lib/markdown/render-plain-markdown.ts', () => ({}))
jest.mock('@/lib/library/render-markdown-document.ts', () => ({}))
jest.mock('@/lib/services/markdown-render-html', () => ({}))
jest.mock('@/lib/themes/drafts', () => {
  const actual = jest.requireActual('@/lib/themes/drafts')
  return { ...actual, readDraft: async (id: string) => { throw new actual.ThemeDraftNotFoundError(id) } }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: (...args: unknown[]) => publishRealtime(...args) }))

import { isRunOpen, runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control'
import { GET as transcriptGET, POST as messagesPOST } from '@/server/routes/v1/messages/route'
import { POST as messagePOST } from '@/server/routes/v1/messages/[id]/route'
import { POST as chatMessagePOST } from '@/server/routes/v1/chats/[id]/messages/[messageId]/route'
import { POST as chatMessagesPOST } from '@/server/routes/v1/chats/[id]/messages/route'
import { GET as brahmaGET } from '@/server/routes/v1/brahma-console/[id]/route'
import { GET as brahmaMessagesGET, POST as brahmaPOST } from '@/server/routes/v1/brahma-console/[id]/messages/route'
import { GET as calliopeGET, POST as calliopePOST } from '@/server/routes/v1/calliope/[id]/messages/route'
import { GET as helpGET, POST as helpPOST } from '@/server/routes/v1/help-chats/[id]/messages/route'
import { handleStorytellerRunAction } from '@/server/routes/v1/chats/[id]/actions/storyteller'
import { useFakeRepositories } from '@/__tests__/helpers/fake-repositories'

const ID = '11111111-1111-4111-8111-111111111111'
const SEAT = '22222222-2222-4222-8222-222222222222'
const at = { params: Promise.resolve({ id: ID }) }
type Handler = (req: Request, args: typeof at) => Promise<Response>

function chatIs(chat: object): void {
  ;(globalThis as any).__ctx = {
    user: { id: 'u1' },
    repos: {
      chats: {
        findById: async () => ({
          id: ID,
          participants: [{ id: SEAT, type: 'CHARACTER', characterId: 'c', controlledBy: 'user', isActive: true, status: 'active' }],
          ...chat,
        }),
        getMessages: async () => [],
        getMessageCount: async () => 0,
        getTranscriptVersion: async () => 7,
      },
    },
  }
}

const post = (url: string, body: object) =>
  new Request(`http://localhost${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** A run that goes on until it is let go. */
function openRun(options: { opening?: boolean } = {}) {
  let release!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  const run = runWithTurnControl(ID, () => released, options)
  return { end: async () => { release(); await run } }
}

const line = { content: 'Good evening.' }
const SENDS: Array<[string, object, jest.Mock, () => Promise<Response>]> = [
  ['the Salon', {}, handleSendMessage, () => (messagesPOST as Handler)(post(`/api/v1/messages?chatId=${ID}`, line), at)],
  ['the Salon, by chat', {}, handleSendMessage, () => (chatMessagesPOST as Handler)(post(`/api/v1/chats/${ID}/messages`, line), at)],
  ['a seat asked to speak', {}, handleSendMessage, () => (messagesPOST as Handler)(post(`/api/v1/messages?chatId=${ID}`, { continueMode: true, respondingParticipantId: SEAT }), at)],
  ['the Brahma Console', { chatType: 'brahma' }, handleBrahmaConsoleMessage, () => (brahmaPOST as Handler)(post('/', line), at)],
  ['Calliope', { chatType: 'calliope', themeDraftId: 'd' }, handleCalliopeMessage, () => (calliopePOST as Handler)(post('/', line), at)],
  ['the help chat', { chatType: 'help' }, handleHelpChatMessage, () => (helpPOST as Handler)(post('/', line), at)],
]

beforeEach(() => {
  jest.clearAllMocks()
  for (const handler of [handleSendMessage, handleBrahmaConsoleMessage, handleCalliopeMessage, handleHelpChatMessage]) {
    handler.mockImplementation(async () => new ReadableStream({ start: (controller) => controller.close() }))
  }
  gateConsolePictures.mockResolvedValue({ ok: true, described: new Map() })
})

describe('a send beside an open run', () => {
  it.each(SENDS)('%s: is refused with a reason, and goes once the run has ended', async (_name, chat, handler, send) => {
    chatIs(chat)
    const run = openRun()
    const refused = await send()
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'RUN_OPEN', error: expect.stringContaining('A reply is still being written') })
    expect(handler).not.toHaveBeenCalled()
    await run.end()
    expect((await send()).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('Calliope: is refused before a picture is described', async () => {
    chatIs({ chatType: 'calliope', themeDraftId: 'd' })
    const run = openRun()
    await (calliopePOST as Handler)(post('/', line), at)
    expect(gateConsolePictures).not.toHaveBeenCalled()
    await run.end()
  })

  it('a storyteller selection is refused too', async () => {
    chatIs({})
    planStorytellerRun.mockResolvedValue({ round: {}, turns: [] })
    const run = openRun()
    const res = await handleStorytellerRunAction(post('/', { roundId: SEAT, participantIds: [SEAT] }), ID, (globalThis as any).__ctx)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ code: 'RUN_OPEN', error: expect.stringContaining('A reply is still being written') })
    expect(runStorytellerRound).not.toHaveBeenCalled()
    await run.end()
  })

  it('lets through what waits its turn: a whisper, and a request to open the chat', async () => {
    chatIs({})
    const run = openRun()
    const whisper = await (chatMessagesPOST as Handler)(post('/', { ...line, targetParticipantIds: [SEAT] }), at)
    const opening = await (chatMessagesPOST as Handler)(post('/', { continueMode: true, opening: true }), at)
    expect([whisper.status, opening.status]).toEqual([200, 200])
    await run.end()
  })

  it('lets a send wait for the opening, and refuses a second beside it', async () => {
    chatIs({})
    const opening = openRun({ opening: true })
    const send = SENDS[0][3]
    expect((await send()).status).toBe(200)
    const waiting = openRun()
    expect((await send()).status).toBe(409)
    await Promise.all([opening.end(), waiting.end()])
  })
})

describe('a regenerate is a run like a send', () => {
  const MESSAGE = '33333333-3333-4333-8333-333333333333'
  const said = { type: 'message', id: MESSAGE, role: 'ASSISTANT', content: 'Never.', participantId: SEAT, createdAt: '2026-11-02T09:00:00.000Z' }
  const swipe = (query = '') => (messagePOST as Handler)(
    new Request(`http://localhost/api/v1/messages/${MESSAGE}?action=swipe${query}`, { method: 'POST' }),
    { params: Promise.resolve({ id: MESSAGE }) },
  )
  const uncensored = (query = '') => (chatMessagePOST as unknown as (req: Request, args: object) => Promise<Response>)(
    new Request(`http://localhost/api/v1/chats/${ID}/messages/${MESSAGE}?action=retry-uncensored${query}`, { method: 'POST' }),
    { params: Promise.resolve({ id: ID, messageId: MESSAGE }) },
  )
  const WAYS: Array<[string, () => Promise<Response>]> = [
    ['streamed', () => swipe('&stream=1')],
    ['whole', () => swipe()],
    ['on the uncensored desk, streamed', () => uncensored('&stream=1')],
    ['on the uncensored desk, whole', () => uncensored()],
  ]

  beforeEach(() => {
    chatIs({})
    const { repos } = (globalThis as any).__ctx
    repos.chats.getMessages = async () => [said]
    repos.chats.findChatIdForMessage = async () => ID
    // The line has no memories, so there is nothing to ask.
    useFakeRepositories({ memories: { findBySourceMessageIds: async () => [] } })
  })

  it.each(WAYS)('%s: it is reported and stoppable, and a send beside it is refused', async (_name, ask) => {
    let release!: () => void
    regenerateMessageAsSwipe.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ id: 'm-2', content: 'Always.' }) }))
    const answer = ask()
    for (let i = 0; i < 50 && !release; i++) await new Promise((resolve) => setImmediate(resolve))
    expect(isRunOpen(ID)).toBe(true)
    expect((await SENDS[0][3]()).status).toBe(409)
    expect(handleSendMessage).not.toHaveBeenCalled()
    const stopped = stopActiveTurns(ID)
    release()
    expect(await stopped).toEqual({ stopped: 1, settled: true })
    await (await answer).text()
    expect(isRunOpen(ID)).toBe(false)
    expect(publishRealtime).toHaveBeenCalledWith('chatRuns', ID)
  })

  it.each(WAYS)('%s: it is refused beside an open run, an opening too', async (_name, ask) => {
    for (const opening of [false, true]) {
      const run = openRun({ opening })
      const refused = await ask()
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({ code: 'RUN_OPEN' })
      await run.end()
    }
    expect(regenerateMessageAsSwipe).not.toHaveBeenCalled()
  })
})

describe('what a read says of a run', () => {
  const READS: Array<[string, object, () => Promise<Response>, (body: any) => unknown]> = [
    ['the Salon’s transcript', {}, () => (transcriptGET as Handler)(new Request(`http://localhost/api/v1/messages?chatId=${ID}&action=transcript&knownVersion=7`), at), (body) => body.runOpen],
    ['the Brahma Console', { chatType: 'brahma' }, () => (brahmaGET as Handler)(new Request('http://localhost/'), at), (body) => body.chat.runOpen],
    ['the Brahma Console’s messages', { chatType: 'brahma' }, () => (brahmaMessagesGET as Handler)(new Request('http://localhost/'), at), (body) => body.runOpen],
    ['Calliope', { chatType: 'calliope', themeDraftId: 'no-such-draft' }, () => (calliopeGET as Handler)(new Request('http://localhost/'), at), (body) => body.runOpen],
    ['the help chat', { chatType: 'help' }, () => (helpGET as Handler)(new Request('http://localhost/'), at), (body) => body.runOpen],
  ]
  it.each(READS)('%s', async (_name, chat, read, runOpen) => {
    chatIs(chat)
    const run = openRun()
    expect(runOpen(await (await read()).json())).toBe(true)
    await run.end()
    expect(runOpen(await (await read()).json())).toBe(false)
  })

  it('the end of a run is announced, once it is no longer open', async () => {
    const run = openRun()
    expect(publishRealtime).not.toHaveBeenCalled()
    let openWhenAnnounced = true
    publishRealtime.mockImplementation(() => { openWhenAnnounced = isRunOpen(ID) })
    await run.end()
    expect(publishRealtime).toHaveBeenCalledWith('chatRuns', ID)
    expect(openWhenAnnounced).toBe(false)
  })
})
