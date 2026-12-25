/**
 * `?action=stop-turn` on the conversations outside the Salon (the Brahma
 * Console, Calliope, a help chat): each stops the run open for its own chat,
 * and refuses a chat of another kind without touching its run.
 */

jest.mock('@/lib/api/middleware', () => ({
  ...jest.requireActual('@/lib/api/middleware/actions'),
  createContextParamsHandler: (handler: (...args: unknown[]) => Promise<Response>) =>
    async (req: Request, { params }: { params: Promise<unknown> }) => handler(req, (globalThis as any).__ctx, await params),
}))

import { isCurrentTurnStopped, currentTurnStopSignal, runWithTurnControl } from '@/lib/chat/turn-control'
import { POST as brahmaPOST } from '@/server/routes/v1/brahma-console/[id]/route'
import { POST as calliopePOST } from '@/server/routes/v1/calliope/[id]/route'
import { POST as helpPOST } from '@/server/routes/v1/help-chats/[id]/route'

type Post = (req: Request, args: { params: Promise<{ id: string }> }) => Promise<Response>

const SURFACES: Array<[string, Post, object]> = [
  ['brahma-console', brahmaPOST as Post, { chatType: 'brahma' }],
  ['calliope', calliopePOST as Post, { chatType: 'calliope', themeDraftId: 'draft-1' }],
  ['help-chats', helpPOST as Post, { chatType: 'help' }],
]

const stop = (surface: string, POST: Post) =>
  POST(new Request(`http://localhost/api/v1/${surface}/chat-1?action=stop-turn`, { method: 'POST' }), {
    params: Promise.resolve({ id: 'chat-1' }),
  })

function chatIs(chat: object): void {
  ;(globalThis as any).__ctx = { user: { id: 'u1' }, repos: { chats: { findById: async () => ({ id: 'chat-1', ...chat }) } } }
}

/** A run that goes on until it is stopped, and says whether it was. */
function openRun() {
  let release!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  const run = runWithTurnControl('chat-1', async () => {
    const signal = currentTurnStopSignal()!
    await Promise.race([released, new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))])
    return isCurrentTurnStopped()
  })
  return { run, release }
}

it.each(SURFACES)('%s: stops the run open for the chat', async (surface, POST, chat) => {
  chatIs(chat)
  const { run } = openRun()
  const res = await stop(surface, POST)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ stopped: 1, settled: true })
  expect(await run).toBe(true)
})

it.each(SURFACES)('%s: leaves the run of another kind of chat alone', async (surface, POST) => {
  chatIs({ chatType: 'salon' })
  const { run, release } = openRun()
  expect((await stop(surface, POST)).status).toBe(404)
  release()
  expect(await run).toBe(false)
})
