import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'

import {
  clearKnownImageModelOutputs,
  OpenRouterImageProvider,
} from '@/plugins/dist/qtap-plugin-openrouter/image-provider'
import type { ImageGenParams } from '@quilltap/plugin-sdk'

// A free-text style, outside the SDK's 'vivid' | 'natural' union; the provider
// turns it into prompt text, which is what the test checks.
const FREE_TEXT_STYLE = 'art deco' as unknown as ImageGenParams['style']

const FALLBACK_IMAGE_MODELS = [
  'google/gemini-2.5-flash-preview-native-image',
  'google/gemini-3-pro-image-preview',
  'openai/gpt-5-image',
  'openai/gpt-5-image-mini',
]

describe('OpenRouterImageProvider', () => {
  let provider: OpenRouterImageProvider
  let fetchMock: jest.Mock
  const originalFetch = global.fetch
  const apiKey = 'test-openrouter-key'

  beforeEach(() => {
    jest.clearAllMocks()
    // What the provider learns of a model's outputs is process-wide (#695).
    clearKnownImageModelOutputs()
    provider = new OpenRouterImageProvider()
    fetchMock = jest.fn()
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  it.each([
    ['nothing else', {}],
    ['some prose, which is not a refusal', { choices: [{ message: { content: 'Here is your' }, finish_reason: 'error' }] }],
  ])('throws the error a 200 answer carries beside %s', async (_what, rest) => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ error: { code: 502, message: 'Provider returned error' }, ...rest }),
    })
    await expect(provider.generateImage({ prompt: 'a brass kettle' }, apiKey)).rejects.toMatchObject({
      code: 'NETWORK',
      message: 'OpenRouter API error: 502 - Provider returned error',
    })
  })

  it('sends image generation requests through chat completions with modalities and image_config', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              images: [
                {
                  image_url: {
                    url: 'data:image/png;base64,abc123',
                  },
                },
              ],
            },
          },
        ],
      }),
    })

    const result = await provider.generateImage(
      {
        prompt: 'A moonlit portrait',
        negativePrompt: 'extra limbs',
        style: FREE_TEXT_STYLE,
        aspectRatio: '16:9',
        quality: 'hd',
        model: 'openai/gpt-5-image',
      },
      apiKey,
    )

    expect(result.images).toEqual([
      {
        data: 'abc123',
        mimeType: 'image/png',
      },
    ])
    expect(fetchMock).toHaveBeenCalledWith(
      'https://openrouter.ai/api/v1/chat/completions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: `Bearer ${apiKey}`,
          'X-Title': 'Quilltap',
        }),
      }),
    )

    const [, requestInit] = fetchMock.mock.calls[0]
    const body = JSON.parse(requestInit.body as string)

    expect(body).toMatchObject({
      model: 'openai/gpt-5-image',
      modalities: ['image', 'text'],
      image_config: {
        aspect_ratio: '16:9',
        image_size: '4K',
      },
    })
    expect(body.messages[0].content).toContain('A moonlit portrait')
    expect(body.messages[0].content).toContain('Avoid the following in the image: extra limbs')
    expect(body.messages[0].content).toContain('Use a art deco artistic style.')
  })

  it('parses inline image data from multipart fallback responses', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: [
                {
                  type: 'text',
                  text: 'Here is your image.',
                },
                {
                  type: 'input_image',
                  inline_data: {
                    data: 'xyz789',
                    mimeType: 'image/webp',
                  },
                },
              ],
            },
          },
        ],
      }),
    })

    const result = await provider.generateImage({ prompt: 'A velvet coat' }, apiKey)

    expect(result.images).toEqual([
      {
        data: 'xyz789',
        mimeType: 'image/webp',
      },
    ])
  })

  it('returns a concise refusal message when the model declines to generate an image', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              refusal: 'I cannot create that image because it violates the policy.',
            },
          },
        ],
      }),
    })

    await expect(provider.generateImage({ prompt: 'Forbidden portrait' }, apiKey)).rejects.toThrow(
      'Model declined to generate an image: I cannot create that image because it violates the policy.',
    )
    // ...and says so in the code the host's Concierge reads.
    await expect(provider.generateImage({ prompt: 'Forbidden portrait' }, apiKey)).rejects.toMatchObject({
      code: 'MODERATION_REJECTED',
    })
  })

  it('advertises the updated fallback image-capable model list', () => {
    expect(provider.supportedModels).toEqual(FALLBACK_IMAGE_MODELS)
  })

  /** A `GET /models` answer listing these models. */
  function modelList(data: unknown[]) {
    return { ok: true, status: 200, json: async () => ({ data }), text: async () => '' }
  }

  /**
   * One model as OpenRouter's `GET /models` documents it
   * (https://openrouter.ai/docs/api-reference/models/get-models): the output
   * types are `architecture.output_modalities`, an array (#538). No
   * `/models` answer is recorded in the fixtures; these are built from the
   * documented model object.
   */
  function documentedModel(id: string, inputs: string[], outputs: string[]) {
    return {
      id,
      canonical_slug: id,
      name: id,
      created: 1767225600,
      description: 'An invented model',
      context_length: 32768,
      architecture: {
        modality: `${inputs.join('+')}->${outputs.join('+')}`,
        input_modalities: inputs,
        output_modalities: outputs,
        tokenizer: 'Other',
        instruct_type: null,
      },
      pricing: { prompt: '0.000001', completion: '0.000004', image: '0.00004' },
      top_provider: { context_length: 32768, max_completion_tokens: 8192, is_moderated: false },
      per_request_limits: null,
      supported_parameters: ['max_tokens', 'temperature'],
    }
  }

  it('discovers image models from the documented architecture.output_modalities field', async () => {
    // Model discovery reads `GET /models` over a direct, bounded fetch (the
    // OpenRouter SDK is gone, refactor 4.17 spec 2 Phase 4).
    fetchMock.mockResolvedValue(modelList([
      documentedModel('vendor/paints', ['text', 'image'], ['image', 'text']),
      documentedModel('vendor/talks', ['text'], ['text']),
      documentedModel('vendor/sees', ['text', 'image'], ['text']),
      documentedModel('vendor/draws', ['text'], ['image']),
    ]))

    const models = await provider.getAvailableModels(apiKey)

    expect(models).toEqual(['vendor/paints', 'vendor/draws'])
    expect(models).not.toEqual(FALLBACK_IMAGE_MODELS)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    // Asked for image output, so a model that outputs only images is listed (#639).
    expect(url).toBe('https://openrouter.ai/api/v1/models?output_modalities=image')
    expect(init.method).toBe('GET')
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${apiKey}`, 'X-Title': 'Quilltap' })
    expect(init.signal).toBeDefined()
  })

  it('throws when the API reports no image models, so callers can label the fallback honestly', async () => {
    fetchMock.mockResolvedValue(modelList([
      documentedModel('vendor/talks', ['text'], ['text']),
      documentedModel('vendor/sees', ['text', 'image'], ['text']),
    ]))

    await expect(provider.getAvailableModels(apiKey)).rejects.toThrow(
      'no image-output models'
    )
  })

  it('throws when discovery is unavailable, so callers can label the fallback honestly', async () => {
    fetchMock.mockRejectedValue(new Error('network unavailable'))

    await expect(provider.getAvailableModels(apiKey)).rejects.toThrow('network unavailable')
  })

  /** A chat-completions answer holding one picture. */
  const pictureAnswer = {
    ok: true,
    json: async () => ({ choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,abc123' } }] } }] }),
  }

  /** The `modalities` of every chat-completions request, in order. */
  const requestedModalities = () => fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('/chat/completions'))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string).modalities)

  it('asks an image-only model it has listed for the image alone (#639)', async () => {
    fetchMock.mockResolvedValueOnce(modelList([
      documentedModel('vendor/paints', ['text'], ['image', 'text']),
      documentedModel('vendor/draws', ['text'], ['image']),
    ]))
    await provider.getAvailableModels(apiKey)
    fetchMock.mockResolvedValue(pictureAnswer)

    await provider.generateImage({ prompt: 'a lighthouse', model: 'vendor/draws' }, apiKey)
    await provider.generateImage({ prompt: 'a lighthouse', model: 'vendor/paints' }, apiKey)
    expect(requestedModalities()).toEqual([['image'], ['image', 'text']])
  })

  it('retries an unlisted model once with the image alone when OpenRouter answers a 4xx', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 400, text: async () => 'output modality text is not supported' })
      .mockResolvedValue(pictureAnswer)

    const result = await provider.generateImage({ prompt: 'a lighthouse', model: 'vendor/draws' }, apiKey)
    expect(result.images).toHaveLength(1)
    expect(requestedModalities()).toEqual([['image', 'text'], ['image']])

    // Remembered: the next picture asks for the image alone at once.
    await provider.generateImage({ prompt: 'a harbor', model: 'vendor/draws' }, apiKey)
    expect(requestedModalities()).toEqual([['image', 'text'], ['image'], ['image']])
  })

  it('shares what one provider learned with the next, as the plugin builds one per call (#695)', async () => {
    // A listing by one provider informs a picture drawn by another.
    fetchMock.mockResolvedValueOnce(modelList([documentedModel('vendor/draws', ['text'], ['image'])]))
    await new OpenRouterImageProvider().getAvailableModels(apiKey)
    fetchMock.mockResolvedValue(pictureAnswer)
    await new OpenRouterImageProvider().generateImage({ prompt: 'a lighthouse', model: 'vendor/draws' }, apiKey)
    expect(requestedModalities()).toEqual([['image']])

    // A fallback learned by one provider spares the next its failed first request.
    fetchMock.mockReset()
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 404, text: async () => 'No endpoints found that support the requested output modalities: image, text' })
      .mockResolvedValue(pictureAnswer)
    await new OpenRouterImageProvider().generateImage({ prompt: 'a harbor', model: 'vendor/sketches' }, apiKey)
    await new OpenRouterImageProvider().generateImage({ prompt: 'a harbor', model: 'vendor/sketches' }, apiKey)
    expect(requestedModalities()).toEqual([['image', 'text'], ['image'], ['image']])
  })

  it('does not retry a refusal, an auth failure or a server error', async () => {
    for (const [status, body] of [[400, 'blocked by safety system'], [401, 'bad key'], [500, 'oops']] as const) {
      fetchMock.mockReset()
      fetchMock.mockResolvedValue({ ok: false, status, text: async () => body })
      await expect(provider.generateImage({ prompt: 'x', model: 'vendor/unknown' }, apiKey)).rejects.toThrow()
      expect(requestedModalities()).toEqual([['image', 'text']])
    }
  })

  it.each([
    ['the first answer', [403]],
    ['the answer to the retry', [400, 403]],
  ])("takes a prompt OpenRouter's own moderation blocked for a refusal, in %s, and does not quote it (S12.P39)", async (_what, statuses) => {
    const moderated = {
      error: { code: 403, message: 'Your input was flagged', metadata: { reasons: ['violence'], flagged_input: 'a private line' } },
    }
    for (const status of statuses) {
      const body = status === 403 ? moderated : { error: { code: status, message: 'Unsupported modality' } }
      fetchMock.mockResolvedValueOnce({ ok: false, status, text: async () => JSON.stringify(body) })
    }
    await expect(provider.generateImage({ prompt: 'a brass kettle', model: 'vendor/unknown' }, apiKey)).rejects.toMatchObject({
      code: 'MODERATION_REJECTED',
      message: 'OpenRouter API error: 403 - Your input was flagged',
    })
    expect(fetchMock).toHaveBeenCalledTimes(statuses.length)
  })

  it('returns the built-in model list when no API key is provided', async () => {
    const models = await provider.getAvailableModels()

    expect(models).toEqual(FALLBACK_IMAGE_MODELS)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
