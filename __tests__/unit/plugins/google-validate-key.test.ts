/**
 * Google key check (#485) — a key is proven by listing models, never by a
 * generation.
 *
 * `validateApiKey` used to call `generateContent` on a hard-coded model and
 * read any failure as a bad key: a retired model, a model the key's project
 * cannot use, or an exhausted quota all reported a valid key as invalid, and
 * every check spent a generation. The SDK is mocked (`__mocks__/@google/genai.ts`
 * via `moduleNameMapper`); nothing here reaches the network.
 */

import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'

// `moduleNameMapper` points '@google/genai' at the manual mock, which the root
// cannot type-import (the SDK lives in the plugin's node_modules).
const MockGoogleGenAI = (jest.requireActual('@google/genai') as { GoogleGenAI: jest.Mock }).GoogleGenAI

function notFound(): Error {
  return Object.assign(new Error('models/gemini-2.5-flash is not found for API version v1beta'), {
    status: 404,
  })
}

describe('GoogleProvider.validateApiKey', () => {
  let generateContent: jest.Mock
  let list: jest.Mock

  beforeEach(() => {
    generateContent = jest.fn().mockRejectedValue(notFound())
    list = jest.fn()
    MockGoogleGenAI.mockReset()
    MockGoogleGenAI.mockImplementation(() => ({
      models: { generateContent, list, generateContentStream: jest.fn(), countTokens: jest.fn() },
    }))
  })

  it('accepts a key whose model list loads, even when the old probe model is gone', async () => {
    list.mockResolvedValue({ page: [{ name: 'models/gemini-3-pro' }] })

    await expect(new GoogleProvider().validateApiKey('valid-key')).resolves.toBe(true)
    expect(list).toHaveBeenCalledTimes(1)
    expect(generateContent).not.toHaveBeenCalled()
  })

  it('rejects a key when the model list throws', async () => {
    list.mockRejectedValue(Object.assign(new Error('API key not valid'), { status: 400 }))

    await expect(new GoogleProvider().validateApiKey('bad-key')).resolves.toBe(false)
    expect(generateContent).not.toHaveBeenCalled()
  })
})
