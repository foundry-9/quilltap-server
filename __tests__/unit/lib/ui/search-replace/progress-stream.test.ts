/** The bar's events while a global replacement runs: read as they come, and a broken stream is only a bar that stops. */

import { readReplaceProgress } from '@/lib/ui/search-replace/progress-stream'

const realFetch = global.fetch
const fetchMock = jest.fn()
const onEvent = jest.fn()
const signal = new AbortController().signal

/** A reply of `text`, cut into reads of `chunk` bytes. */
function reply(text: string, chunk = 7): Response {
  const bytes = new TextEncoder().encode(text)
  let at = 0
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (at >= bytes.length) return controller.close()
        controller.enqueue(bytes.slice(at, (at += chunk)))
      },
    }),
  )
}

beforeEach(() => {
  fetchMock.mockReset()
  onEvent.mockReset()
  global.fetch = fetchMock as unknown as typeof fetch
})
afterAll(() => {
  global.fetch = realFetch
})

it('asks for its own run and hands on each event, split reads and all', async () => {
  fetchMock.mockResolvedValue(reply('data: {"done":1,"total":3}\n\n: a comment\ndata: \n\ndata: {"done":3,"total":3}\n\n'))
  await readReplaceProgress('run 1&2', signal, onEvent)
  expect(fetchMock).toHaveBeenCalledWith('/api/v1/search-replace?action=global-progress&id=run%201%262', {
    signal,
    headers: { Accept: 'text/event-stream' },
  })
  expect(onEvent.mock.calls).toEqual([[{ done: 1, total: 3 }], [{ done: 3, total: 3 }]])
})

it('passes over a frame that is no JSON', async () => {
  fetchMock.mockResolvedValue(reply('data: {oops\n\ndata: {"done":2}\n\n'))
  await readReplaceProgress('r', signal, onEvent)
  expect(onEvent.mock.calls).toEqual([[{ done: 2 }]])
})

it('reads nothing from a refusal, and never throws', async () => {
  fetchMock.mockResolvedValue(new Response('data: {"done":9}\n\n', { status: 404 }))
  await expect(readReplaceProgress('r', signal, onEvent)).resolves.toBeUndefined()
  fetchMock.mockRejectedValue(new Error('offline'))
  await expect(readReplaceProgress('r', signal, onEvent)).resolves.toBeUndefined()
  expect(onEvent).not.toHaveBeenCalled()
})
