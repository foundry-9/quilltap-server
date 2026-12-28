/**
 * Errors Ollama reports after a reply has started (#1084). The status is
 * already 200 by then, so the error is a line of the stream. A tool call cut
 * off partway is reported the same way, and must reach the host as a cut-off
 * call; anything else must fail the turn with the server's own words.
 */
import { afterEach, describe, expect, it, jest } from '@jest/globals'

import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'
import { extractFinishReason } from '@/lib/llm/extract-finish-reason'
import { findIncompleteToolCalls } from '@/lib/llm/incomplete-tool-calls'
import { sendLoggedLLMMessage } from '@/lib/llm/logged-send'

import { parseOpenAIToolCalls } from '@quilltap/plugin-sdk/runtime'
import type { LLMParams, StreamChunk } from '@quilltap/plugin-sdk'

const params = { model: 'qwen3:8b', messages: [{ role: 'user', content: 'hi' }] } as unknown as LLMParams
const CUT_OFF =
  'llama-server returned invalid tool call arguments for "write_file": unexpected end of JSON input'

const originalFetch = global.fetch
const provider = new OllamaProvider('http://localhost:11434')
let cancelled: boolean

afterEach(() => {
  global.fetch = originalFetch
})

function mockBody(body: string): void {
  cancelled = false
  const reads = [new TextEncoder().encode(body)]
  global.fetch = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => (reads.length ? { done: false, value: reads.shift() } : { done: true, value: undefined }),
        releaseLock: () => {},
        cancel: async () => {
          cancelled = true
        },
      }),
    },
  } as never) as unknown as typeof fetch
}

const mockLines = (...lines: object[]) => mockBody(lines.map((l) => JSON.stringify(l) + '\n').join(''))

function mockRefusal(status: number, body: string) {
  const fetchMock = jest.fn().mockResolvedValue({ ok: false, status, text: async () => body } as never)
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

/** Reads the stream to its end; an error it throws is kept beside what came before it. */
async function read(p: LLMParams = params) {
  const chunks: StreamChunk[] = []
  let error: Error | undefined
  try {
    for await (const chunk of provider.streamMessage(p, '')) chunks.push(chunk)
  } catch (e) {
    error = e as Error
  }
  return { error, text: chunks.map((c) => c.content).join(''), finals: chunks.filter((c) => c.done) }
}

const said = (content: string) => ({ message: { role: 'assistant', content }, done: false })

describe('an error line in an Ollama stream', () => {
  it.each([
    ['a plain message', { error: 'the runner has stopped' }, 'Ollama API error: the runner has stopped'],
    ['an object', { error: { message: 'out of memory' } }, 'Ollama API error: out of memory'],
    [
      'badly written arguments, which are not a cut-off call',
      { error: 'invalid tool call arguments for "write_file": invalid character \'x\' in literal' },
      'Ollama API error: invalid tool call arguments for "write_file": invalid character \'x\' in literal',
    ],
  ])('throws the words of %s and hangs up', async (_label, line, message) => {
    mockLines(said('One moment.'), line)
    const { error, text, finals } = await read()
    expect(error?.message).toBe(message)
    expect(text).toBe('One moment.')
    expect(finals).toEqual([])
    expect(cancelled).toBe(true)
  })

  it('throws when the error is the last line and has no newline', async () => {
    mockBody(JSON.stringify(said('One moment.')) + '\n' + JSON.stringify({ error: 'the runner has stopped' }))
    expect((await read()).error?.message).toBe('Ollama API error: the runner has stopped')
  })

  it('still skips a line that is not an object', async () => {
    mockBody(`not json\nnull\n7\n${JSON.stringify({ ...said('Hello.'), done: true })}\n`)
    const { error, text, finals } = await read()
    expect(error).toBeUndefined()
    expect(text).toBe('Hello.')
    expect(finals).toHaveLength(1)
  })
})

describe('an Ollama tool call cut off partway', () => {
  it('after some text: keeps the text and names the unfinished call', async () => {
    mockLines(said("I'll write that to story.md. <th"), { error: CUT_OFF })
    const { error, text, finals } = await read()

    expect(error).toBeUndefined()
    // The parser's held-back tail is released too.
    expect(text).toBe("I'll write that to story.md. <th")
    expect(finals).toHaveLength(1)
    const raw = finals[0].rawResponse
    expect(extractFinishReason(raw)).toBe('length')
    expect(findIncompleteToolCalls(raw)).toEqual([
      { name: 'write_file', arguments: {}, callId: expect.stringMatching(/^call_/) },
    ])
    expect(parseOpenAIToolCalls(raw)).toEqual([])
    // No counts came, so none are claimed.
    expect(finals[0].usage).toBeUndefined()
    expect(cancelled).toBe(true)
  })

  it('after thinking only: keeps the thinking', async () => {
    mockLines({ message: { content: '', thinking: 'A story, then.' }, done: false }, { error: CUT_OFF })
    const { error, finals } = await read()
    expect(error).toBeUndefined()
    expect(finals[0].reasoningContent).toBe('A story, then.')
    expect(findIncompleteToolCalls(finals[0].rawResponse).map((c) => c.name)).toEqual(['write_file'])
  })

  it('after a whole call: reports both, each with an id', async () => {
    const whole = { function: { name: 'roll_dice', arguments: { sides: 20 } } }
    mockLines({ message: { content: '', tool_calls: [whole] }, done: false }, { error: CUT_OFF })
    const raw = (await read()).finals[0].rawResponse
    expect(parseOpenAIToolCalls(raw)).toEqual([
      { name: 'roll_dice', arguments: { sides: 20 }, callId: expect.stringMatching(/^call_/) },
    ])
    expect(findIncompleteToolCalls(raw).map((c) => c.name)).toEqual(['write_file'])
  })

  it('before anything else (HTTP 500): is still a cut-off call, not a failure', async () => {
    mockRefusal(500, JSON.stringify({ error: CUT_OFF }))
    const { error, text, finals } = await read()
    expect(error).toBeUndefined()
    expect(text).toBe('')
    expect(extractFinishReason(finals[0].rawResponse)).toBe('length')
    expect(findIncompleteToolCalls(finals[0].rawResponse).map((c) => c.name)).toEqual(['write_file'])
  })

  it('is not taken for a refusal of the think parameter because of the tool name', async () => {
    const fetchMock = mockRefusal(500, JSON.stringify({ error: CUT_OFF.replace('write_file', 'think_aloud') }))
    expect(findIncompleteToolCalls((await read()).finals[0].rawResponse).map((c) => c.name)).toEqual(['think_aloud'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('an Ollama stream that ends with no done line', () => {
  const call = { function: { name: 'roll_dice', arguments: { sides: 20 } } }

  it('closes with the held text, the calls and the counts, and no finish reason', async () => {
    mockLines(
      { ...said('Rolling. <th'), prompt_eval_count: 7, eval_count: 3 },
      { message: { content: '', thinking: 'A d20.', tool_calls: [call] }, done: false }
    )
    const { error, text, finals } = await read()
    expect(error).toBeUndefined()
    expect(text).toBe('Rolling. <th')
    expect(finals).toHaveLength(1)
    const [final] = finals
    expect(final.usage).toEqual({ promptTokens: 7, completionTokens: 3, totalTokens: 10 })
    expect(final.reasoningContent).toBe('A d20.')
    expect(final.attachmentResults).toEqual({ sent: [], failed: [] })
    expect((final.rawResponse as any).choices).toEqual([{ finish_reason: null }])
    expect(extractFinishReason(final.rawResponse)).toBeNull()
    expect(parseOpenAIToolCalls(final.rawResponse)).toEqual([expect.objectContaining({ name: 'roll_dice', arguments: { sides: 20 } })])
    // The server closed the stream; there is nothing to hang up.
    expect(cancelled).toBe(false)
  })

  it('claims no counts when none came', async () => {
    mockLines(said('Once upon'))
    const { finals } = await read()
    expect(finals).toHaveLength(1)
    expect(finals[0].usage).toBeUndefined()
  })

  it('keeps thinking that was never closed', async () => {
    mockLines(said('<think>A story, then'))
    const { text, finals } = await read()
    expect(text).toBe('')
    expect(finals[0].reasoningContent).toBe('A story, then')
  })

  it('closes a body with nothing in it, or only half a line', async () => {
    for (const body of ['', '{"message":{"content":"On']) {
      mockBody(body)
      const { error, text, finals } = await read()
      expect(error).toBeUndefined()
      expect(text).toBe('')
      expect(finals).toHaveLength(1)
    }
  })

  it('adds no second closing chunk to a finished reply', async () => {
    mockLines(said('Done.'), { message: { content: '' }, done: true, done_reason: 'stop' })
    const { finals } = await read()
    expect(finals).toHaveLength(1)
    expect(extractFinishReason(finals[0].rawResponse)).toBe('stop')
  })

  it('is still refused as a whole answer by a one-answer call', async () => {
    mockLines(said('half an ans'))
    await expect(
      sendLoggedLLMMessage(provider, params, '', { userId: 'u-1', type: 'AI_IMPORT', provider: 'OLLAMA', messages: [], label: 'test' })
    ).rejects.toThrow('closed the connection')
  })
})

describe('other Ollama failures', () => {
  it('an HTTP 500 for another reason still throws', async () => {
    mockRefusal(500, '{"error":"model runner crashed"}')
    const { error, finals } = await read()
    expect(error?.message).toBe('Ollama API error: 500 {"error":"model runner crashed"}')
    expect(finals).toEqual([])
  })

  it('a non-streamed reply that carries an error throws it', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ error: 'the runner has stopped' }),
    } as never) as unknown as typeof fetch
    await expect(provider.sendMessage(params, '')).rejects.toThrow('Ollama API error: the runner has stopped')
  })
})
