/**
 * llama.cpp provider — what goes on the wire, and what comes back off it.
 *
 * Every response shape used here was captured from a running llama-server
 * (build b12774), so the fixtures are the server's own words.
 *
 * Asserted:
 *   - a Base URL pasted with `/v1` means the same server as one without
 *   - profile parameters: allow-listed keys land flat, others do not, and a
 *     profile cannot retarget `model` / `messages` / `stream` / `tools`
 *   - thinking is switched off by default and on only when the profile asks,
 *     in every place llama-server reads it
 *   - the leading run of system messages is folded (Bug 82's constraint)
 *   - image attachments become `image_url` parts; other files are refused
 *   - the stream: reasoning arrives cumulatively, prompt progress keeps the
 *     stream alive without inventing content, tool calls are assembled, and
 *     usage excludes prompt-cache hits
 *   - errors: context overflow names the fix; a failure mid-stream throws
 *   - the model catalog reports the context size the server was started with
 *   - the connection check tells "loading" and "wrong key" apart
 */

import { LlamaCppProvider, normalizeLlamaCppUsage } from '@/plugins/dist/qtap-plugin-llamacpp/provider'
import { checkConnection, describeHttpError, normalizeBaseUrl } from '@/plugins/dist/qtap-plugin-llamacpp/server-info'
import {
  describeLoadedModel,
  describeRouterModel,
  fetchLlamaCppModelCatalog,
  templateSupportsThinking,
} from '@/plugins/dist/qtap-plugin-llamacpp/model-catalog'
import {
  LLAMA_CPP_CONTROL_PARAMS,
  LLAMA_CPP_PROFILE_PARAM_ALLOWLIST,
} from '@/plugins/dist/qtap-plugin-llamacpp/profile-options'
import type { LLMParams, StreamChunk } from '@/plugins/dist/qtap-plugin-llamacpp/types'

const { plugin } = require('../../../plugins/dist/qtap-plugin-llamacpp/index.js')

const BASE = 'http://localhost:9931'

const okCompletion = {
  choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: 'hi' } }],
  usage: { completion_tokens: 4, prompt_tokens: 421, total_tokens: 425, prompt_tokens_details: { cached_tokens: 405 } },
  timings: { cache_n: 405, prompt_n: 16, predicted_n: 4, predicted_per_second: 28.2 },
}

const baseParams = {
  model: 'qwen3.5-9b',
  messages: [{ role: 'user', content: 'hi' }],
} as unknown as LLMParams

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

/** SSE events → fake streaming fetch Response, split into `size`-byte reads. */
function sseResponse(events: Array<object | string>, size = 37) {
  const text = events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('')
  const bytes = new TextEncoder().encode(text)
  const chunks: Uint8Array[] = []
  for (let o = 0; o < bytes.length; o += size) chunks.push(bytes.slice(o, o + size))
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: undefined }),
        releaseLock: () => {},
      }),
    },
    text: async () => '',
  }
}

const delta = (d: object, finish: string | null = null) => ({
  choices: [{ finish_reason: finish, index: 0, delta: d }],
  model: 'qwen3.5-9b',
})

describe('llama.cpp provider', () => {
  const originalFetch = global.fetch
  let fetchMock: jest.Mock
  let provider: LlamaCppProvider

  beforeEach(() => {
    provider = new LlamaCppProvider(BASE)
    fetchMock = jest.fn().mockResolvedValue(jsonResponse(okCompletion))
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
    jest.restoreAllMocks()
  })

  function lastCall(): { url: string; init: any; body: any } {
    const call = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as any[]
    return { url: call[0], init: call[1], body: call[1]?.body ? JSON.parse(call[1].body) : undefined }
  }

  async function sentBody(overrides: Partial<LLMParams> = {}): Promise<any> {
    await provider.sendMessage({ ...baseParams, ...overrides } as LLMParams, '')
    return lastCall().body
  }

  async function collect(params: LLMParams = baseParams): Promise<StreamChunk[]> {
    const chunks: StreamChunk[] = []
    for await (const chunk of provider.streamMessage(params, '')) chunks.push(chunk)
    return chunks
  }

  // -------------------------------------------------------------------------
  describe('base URL', () => {
    it.each([
      ['http://localhost:9931', 'http://localhost:9931'],
      ['http://localhost:9931/', 'http://localhost:9931'],
      ['http://localhost:9931/v1', 'http://localhost:9931'],
      ['http://localhost:9931/v1/', 'http://localhost:9931'],
      ['http://box.lan:8080/llama/V1', 'http://box.lan:8080/llama'],
      [undefined, 'http://localhost:9931'],
    ])('reads %s as %s', (given, expected) => {
      expect(normalizeBaseUrl(given)).toBe(expected)
    })

    it('posts to /v1/chat/completions under the server root', async () => {
      provider = new LlamaCppProvider('http://localhost:9931/v1/')
      await provider.sendMessage(baseParams, '')
      expect(lastCall().url).toBe('http://localhost:9931/v1/chat/completions')
    })

    it('sends a bearer token only when the profile holds a key', async () => {
      await provider.sendMessage(baseParams, '')
      expect(lastCall().init.headers.Authorization).toBeUndefined()
      await provider.sendMessage(baseParams, 'sekrit')
      expect(lastCall().init.headers.Authorization).toBe('Bearer sekrit')
    })
  })

  // -------------------------------------------------------------------------
  describe('profile parameters', () => {
    it('forwards allow-listed sampler keys flat, as numbers', async () => {
      const body = await sentBody({
        profileParameters: { top_k: '20', min_p: 0, dry_multiplier: 0.8, xtc_probability: '0.5', mirostat: '2', seed: 7 },
      })
      expect(body).toMatchObject({ top_k: 20, min_p: 0, dry_multiplier: 0.8, xtc_probability: 0.5, mirostat: 2, seed: 7 })
    })

    it('omits a key left blank and a number that will not parse', async () => {
      const body = await sentBody({ profileParameters: { top_k: '', min_p: 'plenty' } })
      expect(body).not.toHaveProperty('top_k')
      expect(body).not.toHaveProperty('min_p')
    })

    it('drops keys that are not allow-listed', async () => {
      const body = await sentBody({ profileParameters: { n_probs: 5, grammar: 'root ::= "x"', bogus: 1 } })
      expect(body).not.toHaveProperty('n_probs')
      expect(body).not.toHaveProperty('grammar')
      expect(body).not.toHaveProperty('bogus')
    })

    it('never lets a profile retarget the request', async () => {
      const body = await sentBody({
        profileParameters: { model: 'other', messages: [], stream: true, tools: [{}], max_tokens: 1 },
      })
      expect(body.model).toBe('qwen3.5-9b')
      expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
      expect(body).not.toHaveProperty('stream')
      expect(body).not.toHaveProperty('tools')
      expect(body.max_tokens).toBe(4096)
    })

    it('never forwards the control keys as-is', async () => {
      const body = await sentBody({
        profileParameters: { enable_thinking: true, request_timeout_seconds: 30 },
      })
      expect(body).not.toHaveProperty('enable_thinking')
      expect(body).not.toHaveProperty('request_timeout_seconds')
    })

    it('keeps the options schema and the provider lists in step', () => {
      const known = new Set<string>([...LLAMA_CPP_PROFILE_PARAM_ALLOWLIST, ...LLAMA_CPP_CONTROL_PARAMS])
      const schema = plugin.getProviderOptionsSchema()
      const keys = schema.groups.flatMap((g: any) => g.fields.map((f: any) => f.key))
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) expect(known.has(key)).toBe(true)
    })

    it('sends temperature, top_p and stop only when the host supplies them', async () => {
      expect(await sentBody()).not.toHaveProperty('temperature')
      const body = await sentBody({ temperature: 0.6, topP: 0.9, stop: ['\n\n'], maxTokens: 512 })
      expect(body).toMatchObject({ temperature: 0.6, top_p: 0.9, stop: ['\n\n'], max_tokens: 512 })
    })
  })

  // -------------------------------------------------------------------------
  describe('thinking', () => {
    it('is switched off by default, at the template and at the server', async () => {
      const body = await sentBody()
      expect(body.chat_template_kwargs).toEqual({ enable_thinking: false })
      expect(body.thinking_budget_tokens).toBe(0)
      expect(body).not.toHaveProperty('reasoning_effort')
    })

    it('is switched on when the profile asks, with no budget of its own', async () => {
      const body = await sentBody({ profileParameters: { enable_thinking: true } })
      expect(body.chat_template_kwargs).toEqual({ enable_thinking: true })
      expect(body).not.toHaveProperty('thinking_budget_tokens')
    })

    it('sends the effort level both flat and to the template', async () => {
      const body = await sentBody({ profileParameters: { enable_thinking: true, reasoning_effort: 'low' } })
      expect(body.reasoning_effort).toBe('low')
      expect(body.chat_template_kwargs).toEqual({ enable_thinking: true, reasoning_effort: 'low' })
    })

    it('ignores an effort level llama-server does not name', async () => {
      const body = await sentBody({ profileParameters: { enable_thinking: true, reasoning_effort: 'ludicrous' } })
      expect(body).not.toHaveProperty('reasoning_effort')
    })

    it('caps reasoning at the profile budget', async () => {
      const body = await sentBody({ profileParameters: { enable_thinking: true, thinking_budget_tokens: '512' } })
      expect(body.thinking_budget_tokens).toBe(512)
    })

    it('ignores effort and budget while thinking is off', async () => {
      const body = await sentBody({ profileParameters: { reasoning_effort: 'high', thinking_budget_tokens: 512 } })
      expect(body.thinking_budget_tokens).toBe(0)
      expect(body).not.toHaveProperty('reasoning_effort')
    })

    it('merges into hand-set chat_template_kwargs, object or JSON string', async () => {
      const fromObject = await sentBody({ profileParameters: { chat_template_kwargs: { custom: 1 } } })
      expect(fromObject.chat_template_kwargs).toEqual({ custom: 1, enable_thinking: false })
      const fromString = await sentBody({ profileParameters: { chat_template_kwargs: '{"custom":2}' } })
      expect(fromString.chat_template_kwargs).toEqual({ custom: 2, enable_thinking: false })
    })

    it('declares the option the host reads to pick the turn anchor', () => {
      expect(plugin.thinkingTurnRule).toEqual({
        optionKey: 'enable_thinking',
        enabledValues: [true],
        disabledValues: [false],
      })
    })
  })

  // -------------------------------------------------------------------------
  describe('messages', () => {
    it('folds the leading run of system messages into one', async () => {
      const body = await sentBody({
        messages: [
          { role: 'system', content: 'PERSONA' },
          { role: 'system', content: 'REINFORCEMENT' },
          { role: 'system', content: 'SUMMARY' },
          { role: 'user', content: 'hello' },
        ],
      } as Partial<LLMParams>)
      expect(body.messages).toEqual([
        { role: 'system', content: 'PERSONA\n\nREINFORCEMENT\n\nSUMMARY' },
        { role: 'user', content: 'hello' },
      ])
    })

    it('serialises image attachments as image_url parts and reports them sent', async () => {
      const response = await provider.sendMessage(
        {
          ...baseParams,
          messages: [
            {
              role: 'user',
              content: 'What is this?',
              attachments: [
                { id: 'img', filename: 'a.png', mimeType: 'image/png', size: 3, data: 'QUJD' },
                { id: 'pdf', filename: 'a.pdf', mimeType: 'application/pdf', size: 3, data: 'QUJD' },
                { id: 'empty', filename: 'b.png', mimeType: 'image/png', size: 3 },
              ],
            },
          ],
        } as unknown as LLMParams,
        ''
      )
      expect(lastCall().body.messages[0].content).toEqual([
        { type: 'text', text: 'What is this?' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
      ])
      expect(response.attachmentResults?.sent).toEqual(['img'])
      expect(response.attachmentResults?.failed.map((f) => f.id)).toEqual(['pdf', 'empty'])
    })

    it('threads tool calls and their results in OpenAI shape', async () => {
      const body = await sentBody({
        messages: [
          { role: 'user', content: 'roll' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'c1', type: 'function', function: { name: 'roll_dice', arguments: '{"sides":20}' } }],
          },
          { role: 'tool', toolCallId: 'c1', content: '17' },
          { role: 'tool', content: 'orphan' },
        ],
        tools: [{ type: 'function', function: { name: 'roll_dice' } }],
        toolChoice: 'auto',
      } as unknown as Partial<LLMParams>)
      expect(body.messages).toEqual([
        { role: 'user', content: 'roll' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'roll_dice', arguments: '{"sides":20}' } }],
        },
        { role: 'tool', tool_call_id: 'c1', content: '17' },
      ])
      expect(body.tools).toHaveLength(1)
      expect(body.tool_choice).toBe('auto')
    })

    it('maps a JSON-schema response format', async () => {
      const body = await sentBody({
        responseFormat: { type: 'json_schema', jsonSchema: { name: 'x', strict: true, schema: { type: 'object' } } },
      })
      expect(body.response_format).toEqual({
        type: 'json_schema',
        json_schema: { name: 'x', strict: true, schema: { type: 'object' } },
      })
    })
  })

  // -------------------------------------------------------------------------
  describe('usage', () => {
    it('excludes prompt-cache hits from prompt and total tokens', () => {
      expect(normalizeLlamaCppUsage(okCompletion.usage, okCompletion.timings)).toEqual({
        usage: { promptTokens: 16, completionTokens: 4, totalTokens: 20 },
        cacheUsage: { cachedTokens: 405, cacheReadInputTokens: 405 },
      })
    })

    it('reports no cache usage on a cold prompt', () => {
      const result = normalizeLlamaCppUsage({ prompt_tokens: 31, completion_tokens: 120 }, undefined)
      expect(result).toEqual({ usage: { promptTokens: 31, completionTokens: 120, totalTokens: 151 } })
    })

    it('falls back to timings when the server sends no usage object', () => {
      const result = normalizeLlamaCppUsage(undefined, { cache_n: 10, prompt_n: 5, predicted_n: 3 })
      expect(result.usage).toEqual({ promptTokens: 5, completionTokens: 3, totalTokens: 8 })
    })

    it('carries normalized usage and reasoning on a non-streaming reply', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          ...okCompletion,
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '144', reasoning_content: 'twelve twelves' } }],
        })
      )
      const response = await provider.sendMessage(baseParams, '')
      expect(response.content).toBe('144')
      expect(response.reasoningContent).toBe('twelve twelves')
      expect(response.usage).toEqual({ promptTokens: 16, completionTokens: 4, totalTokens: 20 })
      expect(response.cacheUsage).toEqual({ cachedTokens: 405, cacheReadInputTokens: 405 })
    })
  })

  // -------------------------------------------------------------------------
  describe('streaming', () => {
    it('asks for usage and prompt progress', async () => {
      fetchMock.mockResolvedValue(sseResponse([delta({ content: 'hi' }, 'stop'), '[DONE]']))
      await collect()
      expect(lastCall().body).toMatchObject({
        stream: true,
        stream_options: { include_usage: true },
        return_progress: true,
      })
    })

    it('streams reasoning cumulatively, then content, across split reads', async () => {
      fetchMock.mockResolvedValue(
        sseResponse(
          [
            delta({ role: 'assistant', content: null }),
            delta({ reasoning_content: 'Twelve ' }),
            delta({ reasoning_content: 'twelves.' }),
            delta({ content: '14' }),
            delta({ content: '4' }),
            delta({}, 'stop'),
            { choices: [], usage: okCompletion.usage, timings: okCompletion.timings },
            '[DONE]',
          ],
          11
        )
      )
      const chunks = await collect()
      const reasoning = chunks.filter((c) => !c.done && c.reasoningContent).map((c) => c.reasoningContent)
      expect(reasoning).toEqual(['Twelve ', 'Twelve twelves.'])
      expect(chunks.map((c) => c.content).join('')).toBe('144')

      const final = chunks[chunks.length - 1]
      expect(final.done).toBe(true)
      expect(final.reasoningContent).toBe('Twelve twelves.')
      expect(final.usage).toEqual({ promptTokens: 16, completionTokens: 4, totalTokens: 20 })
      expect(final.cacheUsage).toEqual({ cachedTokens: 405, cacheReadInputTokens: 405 })
      expect((final.rawResponse as any).choices[0]).toMatchObject({
        finish_reason: 'stop',
        message: { role: 'assistant', content: '144' },
      })
    })

    it('turns prompt progress into empty heartbeats, never content', async () => {
      const now = jest.spyOn(Date, 'now')
      let clock = 1_000_000
      now.mockImplementation(() => (clock += 6_000))
      const progress = (processed: number) => ({
        choices: [{ finish_reason: null, index: 0, delta: { role: 'assistant', content: null } }],
        prompt_progress: { total: 9000, cache: 0, processed, time_ms: processed },
      })
      fetchMock.mockResolvedValue(
        sseResponse([progress(0), progress(3000), progress(6000), delta({ content: 'done' }, 'stop'), '[DONE]'])
      )
      const chunks = await collect()
      const heartbeats = chunks.filter((c) => !c.done && c.content === '' && !c.reasoningContent)
      expect(heartbeats.length).toBeGreaterThan(0)
      expect(chunks.map((c) => c.content).join('')).toBe('done')
    })

    it('assembles streamed tool calls into a response the plugin can parse', async () => {
      fetchMock.mockResolvedValue(
        sseResponse([
          delta({ tool_calls: [{ index: 0, id: 'TH2V', type: 'function', function: { name: 'roll_dice', arguments: '{' } }] }),
          delta({ tool_calls: [{ index: 0, function: { arguments: '"sides":' } }] }),
          delta({ tool_calls: [{ index: 0, function: { arguments: '20}' } }] }),
          delta({}, 'tool_calls'),
          '[DONE]',
        ])
      )
      const chunks = await collect()
      const final = chunks[chunks.length - 1]
      expect((final.rawResponse as any).choices[0].finish_reason).toBe('tool_calls')
      expect(plugin.parseToolCalls(final.rawResponse)).toEqual([
        { name: 'roll_dice', arguments: { sides: 20 }, callId: 'TH2V' },
      ])
    })

    it('ignores keep-alive comments and unparseable lines', async () => {
      const text = ': ping\n\ndata: {not json\n\ndata: ' + JSON.stringify(delta({ content: 'ok' }, 'stop')) + '\n\ndata: [DONE]\n\n'
      const bytes = new TextEncoder().encode(text)
      let sent = false
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: async () => (sent ? { done: true, value: undefined } : ((sent = true), { done: false, value: bytes })),
            releaseLock: () => {},
          }),
        },
        text: async () => '',
      })
      const chunks = await collect()
      expect(chunks.map((c) => c.content).join('')).toBe('ok')
    })

    it('throws when the server reports an error after the stream has opened', async () => {
      fetchMock.mockResolvedValue(
        sseResponse([delta({ content: 'par' }), { error: { code: 500, message: 'slot crashed', type: 'server_error' } }])
      )
      await expect(collect()).rejects.toThrow('llama.cpp API error: 500 slot crashed')
    })
  })

  // -------------------------------------------------------------------------
  describe('errors', () => {
    it('names the fix when the prompt exceeds the context the server was started with', async () => {
      fetchMock.mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: 400,
              message: 'request (9010 tokens) exceeds the available context size (8192 tokens), try increasing it',
              type: 'exceed_context_size_error',
              n_prompt_tokens: 9010,
              n_ctx: 8192,
            },
          },
          400
        )
      )
      await expect(provider.sendMessage(baseParams, '')).rejects.toThrow(
        /400 the prompt exceeds the context size.*9010 tokens sent, 8192 available.*Max Context/
      )
    })

    it('passes the server message through for anything else', () => {
      const error = describeHttpError(500, JSON.stringify({ error: { code: 500, message: 'image input is not supported', type: 'server_error' } }))
      expect(error.message).toBe('llama.cpp API error: 500 image input is not supported')
    })

    it('survives a body that is not JSON', () => {
      expect(describeHttpError(502, '<html>Bad Gateway</html>').message).toBe('llama.cpp API error: 502 <html>Bad Gateway</html>')
    })
  })

  // -------------------------------------------------------------------------
  describe('model catalog', () => {
    const props = {
      default_generation_settings: { n_ctx: 8192 },
      model_alias: 'qwen3.5-9b',
      modalities: { vision: false, audio: false },
      chat_template: '{%- if enable_thinking is defined %}<think>{% endif %}',
      chat_template_caps: { supports_tools: true, supports_tool_calls: true },
      build_info: 'b12774-171527522',
    }
    const entry = {
      id: 'qwen3.5-9b',
      architecture: { input_modalities: ['text'] },
      meta: { n_ctx: 8192, n_ctx_train: 262144 },
    }

    it('reports the context the server allocated, not the training maximum', () => {
      expect(describeLoadedModel(props, entry)).toEqual({
        id: 'qwen3.5-9b',
        name: 'qwen3.5-9b',
        contextWindow: 8192,
        supportsTools: true,
        supportsImages: false,
        supportsThinking: true,
      })
    })

    it('reports vision when a projector is loaded', () => {
      expect(describeLoadedModel({ ...props, modalities: { vision: true } }, entry).supportsImages).toBe(true)
    })

    it('leaves thinking unstated for a template with no reasoning block', () => {
      expect(templateSupportsThinking('{{ messages }}')).toBeUndefined()
      expect(describeLoadedModel({ ...props, chat_template: '{{ messages }}' }, entry)).not.toHaveProperty('supportsThinking')
    })

    it('lists every model a router offers without asking about each', async () => {
      fetchMock.mockImplementation(async (url: string) =>
        url.endsWith('/props')
          ? jsonResponse({ role: 'router', default_generation_settings: { params: null, n_ctx: 0 } })
          : jsonResponse({
              data: [
                { id: 'gemma-3-4b', architecture: { input_modalities: ['text', 'image'] }, meta: null },
                { id: 'qwen3.5-9b', architecture: { input_modalities: ['text'] }, meta: { n_ctx: 16384 } },
                {},
              ],
            })
      )
      const catalog = await fetchLlamaCppModelCatalog(BASE, '')
      expect(catalog).toEqual([
        { id: 'gemma-3-4b', name: 'gemma-3-4b', contextWindow: undefined, supportsImages: true },
        { id: 'qwen3.5-9b', name: 'qwen3.5-9b', contextWindow: 16384, supportsImages: false },
      ])
      expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('describes a router entry with no id as nothing', () => {
      expect(describeRouterModel({})).toBeNull()
    })

    it('throws rather than return a partial list when the server is unreachable', async () => {
      fetchMock.mockRejectedValue(new Error('fetch failed'))
      await expect(fetchLlamaCppModelCatalog(BASE, '')).rejects.toThrow('fetch failed')
    })
  })

  // -------------------------------------------------------------------------
  describe('connection check', () => {
    function respond(health: number, models: number) {
      fetchMock.mockImplementation(async (url: string) =>
        url.endsWith('/health')
          ? jsonResponse(health === 200 ? { status: 'ok' } : { error: { code: health, message: 'Loading model', type: 'unavailable_error' } }, health)
          : jsonResponse(models === 200 ? { data: [] } : { error: { code: models, message: 'Invalid API Key', type: 'authentication_error' } }, models)
      )
    }

    it('accepts a ready server', async () => {
      respond(200, 200)
      await expect(checkConnection(BASE, '')).resolves.toBe(true)
    })

    it('returns false for a refused key', async () => {
      respond(200, 401)
      await expect(checkConnection(BASE, 'wrong')).resolves.toBe(false)
    })

    it('says so when the model is still loading', async () => {
      respond(503, 503)
      await expect(checkConnection(BASE, '')).rejects.toThrow('still loading its model')
    })

    it('says so when nothing answers', async () => {
      fetchMock.mockRejectedValue(new Error('fetch failed'))
      await expect(checkConnection(BASE, '')).rejects.toThrow(`No llama-server answered at ${BASE}`)
    })

    it('says so when something else is listening there', async () => {
      respond(404, 404)
      await expect(checkConnection(BASE, '')).rejects.toThrow('not as a llama-server')
    })
  })

  // -------------------------------------------------------------------------
  describe('plugin declaration', () => {
    it('offers an API key without demanding one', () => {
      expect(plugin.config).toMatchObject({ requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: true })
    })

    it('declares image transport so the host sends bytes rather than a description', () => {
      expect(plugin.attachmentSupport.supportsAttachments).toBe(true)
      expect(plugin.attachmentSupport.supportedMimeTypes).toContain('image/png')
    })

    it('agrees with its manifest', () => {
      const manifest = require('../../../plugins/dist/qtap-plugin-llamacpp/manifest.json')
      const pkg = require('../../../plugins/dist/qtap-plugin-llamacpp/package.json')
      expect(manifest.version).toBe(pkg.version)
      expect(manifest.providerConfig.providerName).toBe(plugin.metadata.providerName)
      expect(manifest.providerConfig.baseUrlDefault).toBe(plugin.config.baseUrlDefault)
      expect(manifest.providerConfig.acceptsApiKey).toBe(plugin.config.acceptsApiKey)
      expect(manifest.providerConfig.attachmentSupport.mimeTypes).toEqual(plugin.attachmentSupport.supportedMimeTypes)
    })
  })
})
