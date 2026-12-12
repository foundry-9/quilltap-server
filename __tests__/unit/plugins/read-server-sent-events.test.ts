/**
 * @jest-environment node
 *
 * `readServerSentEvents` (`@quilltap/plugin-sdk/runtime`): a
 * `text/event-stream` body read as events, wherever the byte chunks fall
 * (refactor-4-17-first-party-plugins.md §5.10).
 */

import { readServerSentEvents, SSE_INCOMPLETE_EVENT, type ServerSentEvent } from '@quilltap/plugin-sdk/runtime'

/** A body that sends the given pieces (text, raw bytes, or an error) one read at a time. */
function body(pieces: Array<string | Uint8Array | Error>): { stream: ReadableStream<Uint8Array>; cancelled: () => boolean } {
  const encoder = new TextEncoder()
  let next = 0
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces[next++]
      if (piece === undefined) controller.close()
      else if (piece instanceof Error) controller.error(piece)
      else controller.enqueue(typeof piece === 'string' ? encoder.encode(piece) : piece)
    },
    cancel() {
      cancelled = true
    },
  })
  return { stream, cancelled: () => cancelled }
}

/** Every piece one byte at a time. */
function byteByByte(text: string): Uint8Array[] {
  return [...new TextEncoder().encode(text)].map((b) => new Uint8Array([b]))
}

async function readAll(pieces: Array<string | Uint8Array | Error>): Promise<ServerSentEvent[]> {
  const events: ServerSentEvent[] = []
  for await (const event of readServerSentEvents(body(pieces).stream)) events.push(event)
  return events
}

const msg = (data: string, extra: Partial<ServerSentEvent> = {}): ServerSentEvent => ({ event: 'message', data, id: '', ...extra })

describe('readServerSentEvents', () => {
  it('reads data events, with or without the space after the colon', async () => {
    expect(await readAll(['data: {"a":1}\n\ndata:{"b":2}\n\n'])).toEqual([msg('{"a":1}'), msg('{"b":2}')])
  })

  it('joins data lines with a newline and keeps only one leading space off each', async () => {
    expect(await readAll(['data: one\ndata:  two\ndata\n\n'])).toEqual([msg('one\n two\n')])
  })

  it.each([
    ['CRLF', '\r\n'],
    ['LF', '\n'],
    ['CR', '\r'],
  ])('ends lines at %s', async (_name, eol) => {
    expect(await readAll([`data: a${eol}${eol}data: b${eol}${eol}`])).toEqual([msg('a'), msg('b')])
  })

  it('reads the same events however the bytes are cut', async () => {
    const text = 'data: {"text":"Dämmerung — 灯台 🌊"}\r\n\r\nevent: done\r\ndata: end\r\n\r\n'
    const expected = [msg('{"text":"Dämmerung — 灯台 🌊"}'), msg('end', { event: 'done' })]
    expect(await readAll(byteByByte(text))).toEqual(expected)
    expect(await readAll([text])).toEqual(expected)
    // A CRLF split across two reads is one line end, not two.
    expect(await readAll(['data: a\r', '\n\r', '\n'])).toEqual([msg('a')])
  })

  it('drops a leading byte-order mark', async () => {
    expect(await readAll([new Uint8Array([0xef, 0xbb, 0xbf]), 'data: x\n\n'])).toEqual([msg('x')])
  })

  it('names the event, carries the last id, and ignores comments, retry and unknown fields', async () => {
    const text = [
      ': keep-alive',
      'id: 7',
      'retry: 1000',
      'colour: blue',
      'event: delta',
      'data: one',
      '',
      'data: two',
      '',
      'id: bad\0id',
      'data: three',
      '',
      '',
    ].join('\n')
    expect(await readAll([text])).toEqual([msg('one', { event: 'delta', id: '7' }), msg('two', { id: '7' }), msg('three', { id: '7' })])
  })

  it('does not dispatch an event without data', async () => {
    expect(await readAll(['event: ping\n\n: comment\n\ndata: x\n\n'])).toEqual([msg('x')])
  })

  it('accepts trailing blank lines and whitespace at the end', async () => {
    expect(await readAll(['data: x\n\n\n', '  '])).toEqual([msg('x')])
  })

  it.each([
    ['data with no blank line after it', 'data: x\n'],
    ['a line with no end', 'data: {"cut'],
  ])('fails when the stream ends inside an event: %s', async (_name, tail) => {
    const events: ServerSentEvent[] = []
    const error = await (async () => {
      for await (const event of readServerSentEvents(body(['data: whole\n\n', tail]).stream)) events.push(event)
    })().catch((e: unknown) => e)
    expect(events).toEqual([msg('whole')])
    expect(error).toBeInstanceOf(Error)
    expect((error as { code?: string }).code).toBe(SSE_INCOMPLETE_EVENT)
  })

  it('fails without a body', async () => {
    await expect(readServerSentEvents(null).next()).rejects.toThrow('Response body is empty')
  })

  it('passes a body error through as it was thrown', async () => {
    const failure = new Error('terminated')
    const events: ServerSentEvent[] = []
    const error = await (async () => {
      for await (const event of readServerSentEvents(body(['data: a\n\n', failure]).stream)) events.push(event)
    })().catch((e: unknown) => e)
    expect(events).toEqual([msg('a')])
    expect(error).toBe(failure)
  })

  it('cancels the body when the reader stops early', async () => {
    const { stream, cancelled } = body(['data: a\n\ndata: b\n\n', 'data: c\n\n'])
    for await (const event of readServerSentEvents(stream)) {
      expect(event.data).toBe('a')
      break
    }
    expect(cancelled()).toBe(true)
  })

  it('does not cancel a body it read to the end', async () => {
    const { stream, cancelled } = body(['data: a\n\n'])
    const events: ServerSentEvent[] = []
    for await (const event of readServerSentEvents(stream)) events.push(event)
    expect(events).toEqual([msg('a')])
    expect(cancelled()).toBe(false)
  })
})
