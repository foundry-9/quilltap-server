/**
 * A greeting that fails is told (#933): the reason goes into the Green Room,
 * the opening finishes, and only then does the stream carry the error frame.
 * The Salon stops reading at that frame and reads the chat again, so the chat
 * must already say it is opened.
 */

const stopped = { value: false }
jest.mock('@/lib/chat/turn-control', () => ({
  ...jest.requireActual('@/lib/chat/turn-control'),
  runWithTurnControl: jest.fn(async (_chatId: string, fn: () => Promise<void>) => fn()),
  isCurrentTurnStopped: () => stopped.value,
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(), getRepositoriesSafe: jest.fn() }))
jest.mock('@/lib/chat/opening/run', () => ({ runOpening: jest.fn(), waitForOpening: jest.fn() }))

import { runOpening } from '@/lib/chat/opening/run'
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service'

type Frame = Record<string, any>

/** Open a chat whose greeting's first read is `findById`; the frames, in order. */
async function open(findById: () => Promise<unknown>, greets = true): Promise<Frame[]> {
  jest.mocked(runOpening).mockImplementation(async ({ greet, narrator }) => {
    // As the walk does: a phase that throws is logged, and the opening goes on.
    if (greets) await greet?.().catch(() => { thrown = true })
    narrator!.done()
  })
  const stream = await handleSendMessage({ chats: { findById } } as never, 'chat-1', 'u', { continueMode: true, opening: true } as never)
  const text = await new Response(stream).text()
  return text.split('\n\n').filter((part) => part.startsWith('data: ')).map((part) => JSON.parse(part.slice(6)))
}
let thrown = false

const errors = (frames: Frame[]) => frames.filter((f) => f.kind === 'error')
const greenRoomErrors = (frames: Frame[]) => frames.filter((f) => f.kind === 'greenRoom' && f.greenRoom.event === 'log' && f.greenRoom.level === 'error')

beforeEach(() => {
  jest.clearAllMocks()
  stopped.value = false
  thrown = false
})

it('says why in the Green Room, and sends the error once the opening is done', async () => {
  const frames = await open(async () => { throw new Error('401 the key was refused') })

  expect(thrown).toBe(false)
  expect(greenRoomErrors(frames)).toHaveLength(1)
  expect(greenRoomErrors(frames)[0].greenRoom.message).toContain('401 the key was refused')
  expect(errors(frames)).toEqual([expect.objectContaining({ errorType: 'Error', details: '401 the key was refused' })])

  const done = frames.findIndex((f) => f.kind === 'greenRoom' && f.greenRoom.event === 'done')
  const error = frames.indexOf(errors(frames)[0])
  expect(done).toBeGreaterThan(-1)
  expect(error).toBeGreaterThan(done)
  expect(frames.at(-1)).toMatchObject({ kind: 'chainComplete' })
})

it('names no place on the disk', async () => {
  const frames = await open(async () => { throw new Error("EACCES: permission denied, open '/Users/somebody/secret/data.db'") })
  expect(errors(frames)).toHaveLength(1)
  expect(JSON.stringify(frames)).not.toContain('/Users/somebody')
})

it('reports nothing when the operator pressed Stop', async () => {
  const frames = await open(async () => {
    stopped.value = true
    throw new Error('aborted')
  })
  expect(thrown).toBe(true)
  expect(errors(frames)).toEqual([])
  expect(greenRoomErrors(frames)).toEqual([])
  expect(frames.at(-1)).toMatchObject({ kind: 'chainComplete' })
})

it('reports nothing when there is no greeting to fail', async () => {
  const frames = await open(async () => null, false)
  expect(errors(frames)).toEqual([])
  expect(frames.at(-1)).toMatchObject({ kind: 'chainComplete' })
})
