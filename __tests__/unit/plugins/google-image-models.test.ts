/**
 * @jest-environment node
 *
 * The image models Google's plugin offers, and the one it draws with when a
 * request names none, are models Google serves (#629). Google's image
 * generation guide says Imagen is shut down and no longer available through
 * the Gemini API, so the Imagen names are no longer offered. A profile that
 * still names one is sent as it is and fails with Google's own message; it is
 * not quietly moved to another model.
 */

import { GoogleImagenProvider } from '@/plugins/dist/qtap-plugin-google/image-provider'
import { plugin as google } from '@/plugins/dist/qtap-plugin-google/index'

const originalFetch = global.fetch

afterEach(() => {
  global.fetch = originalFetch
})

function answering(status: number, body: unknown): jest.Mock {
  const fetchMock = jest.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }))
  global.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const anImage = {
  candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } }] }, finishReason: 'STOP' }],
}

describe('the models offered without a key', () => {
  it('name no Imagen model', async () => {
    const offered = [
      ...(await new GoogleImagenProvider().getAvailableModels()),
      ...google.image!.getModels!().map((m) => m.id),
      ...google.text!.getModelInfo!().map((m) => m.id),
    ]
    expect(offered.filter((id) => id.startsWith('imagen'))).toEqual([])
  })

  it('are the Gemini image models, each with its aspect ratios', () => {
    const models = google.image!.getModels!()
    expect(models.map((m) => m.id)).toEqual(new GoogleImagenProvider().supportedModels)
    for (const m of models) {
      expect(m.id.startsWith('gemini-')).toBe(true)
      expect(m.supportedAspectRatios).toEqual(expect.arrayContaining(['1:1', '3:4', '16:9']))
    }
  })
})

describe('a request that names no model', () => {
  it('draws with gemini-2.5-flash-image', async () => {
    const fetchMock = answering(200, anImage)
    const result = await new GoogleImagenProvider().generateImage({ prompt: 'a lighthouse at dusk' }, 'k')
    expect(result.images).toHaveLength(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent'
    )
  })
})

describe('a stored profile that names a retired Imagen model', () => {
  it("is sent as named and fails with Google's message", async () => {
    const message = 'models/imagen-4.0-fast-generate-001 is not found for API version v1beta, or is not supported for predict.'
    const fetchMock = answering(404, { error: { code: 404, message, status: 'NOT_FOUND' } })
    const error = await new GoogleImagenProvider()
      .generateImage({ prompt: 'a lighthouse at dusk', model: 'imagen-4-fast' }, 'k')
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(message)
    expect(String(fetchMock.mock.calls[0][0])).toContain('/models/imagen-4.0-fast-generate-001:')
  })
})

describe('the image options', () => {
  it('offer no negative prompt, which no listed model takes', () => {
    const fields = google.image!.getOptionsSchema!({})!.groups.flatMap((g) => g.fields.map((f) => f.key))
    expect(fields).toEqual(['aspectRatio'])
  })
})

describe('the prompt limit (#627)', () => {
  it('is not declared: Google documents only input token limits far above the default', () => {
    expect(google.image!.getConstraints?.()?.maxPromptBytes).toBeUndefined()
  })
})
