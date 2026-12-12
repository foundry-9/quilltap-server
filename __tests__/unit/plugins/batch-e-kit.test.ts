/**
 * @jest-environment node
 *
 * Batch E on the provider kit (refactor-4-17-first-party-plugins.md §6
 * Phase 10): what the move changed beyond the recorded chat streams.
 *
 * - A generated image a provider answers with a URL alone is downloaded
 *   through the host's guarded fetch (`downloadImage`), because every consumer
 *   reads base64 (OpenAI and OpenRouter here; Grok in
 *   `grok-image-provider.test.ts`). Before, OpenAI and Grok put the URL in
 *   `data` and OpenRouter handed back a URL the host never fetched.
 * - `decodeBase64Text` in `/runtime` replaces the Anthropic and Grok copies.
 * - OpenRouter's manifest declares `EMBEDDING_PROVIDER`, so its embedding part
 *   reaches the host's registry under contract 1.
 * - OpenAI's and OpenRouter's embeddings take the shared OpenAI-style client's
 *   rules (#487 and the contract's codes).
 */

import fs from 'node:fs'
import path from 'node:path'

jest.mock('openai', () => {
  const OpenAI = jest.fn()
  return { __esModule: true, default: OpenAI, OpenAI }
})

import OpenAI from 'openai'
import type { HostFetch } from '@quilltap/plugin-sdk'
import { decodeBase64Text } from '@quilltap/plugin-sdk/runtime'
import { createTestHost, type TestHost } from '@quilltap/plugin-sdk/testing'
import { OpenAIImageProvider } from '@/plugins/dist/qtap-plugin-openai/image-provider'
import { OpenRouterImageProvider } from '@/plugins/dist/qtap-plugin-openrouter/image-provider'
import { createOpenAIEmbeddingProvider } from '@/plugins/dist/qtap-plugin-openai/embedding-provider'
import { plugin as openRouterPlugin } from '@/plugins/dist/qtap-plugin-openrouter/index'
import { readSourceFiles, REPO_ROOT } from '../../helpers/source-tree'

// A PNG signature: downloadImage refuses bytes that are not an image (#555).
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

let host: TestHost
let safeFetch: jest.Mock<ReturnType<HostFetch>, Parameters<HostFetch>>

beforeEach(() => {
  safeFetch = jest.fn<ReturnType<HostFetch>, Parameters<HostFetch>>(async (url) => ({
    url,
    status: 200,
    statusText: 'OK',
    ok: true,
    headers: new Headers({ 'content-type': 'image/png' }),
    body: PNG,
    truncated: false,
    redirected: false,
  }))
  host = createTestHost({ safeFetch })
})

afterEach(() => {
  host.withdraw()
  jest.restoreAllMocks()
})

describe('an image answered by URL alone is downloaded', () => {
  it('OpenAI', async () => {
    ;(OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: {
        generate: jest.fn(async () => ({
          data: [{ url: 'https://images.example.com/lantern.png', revised_prompt: 'a lantern' }, { b64_json: 'QUJD' }],
        })),
      },
    }))

    const result = await new OpenAIImageProvider().generateImage({ prompt: 'a lantern', model: 'dall-e-3' }, 'sk-test')

    expect(safeFetch).toHaveBeenCalledTimes(1)
    expect(safeFetch.mock.calls[0][0]).toBe('https://images.example.com/lantern.png')
    expect(safeFetch.mock.calls[0][1]).toMatchObject({ schemes: ['https:'] })
    expect(result.images).toEqual([
      { data: Buffer.from(PNG).toString('base64'), mimeType: 'image/png', revisedPrompt: 'a lantern' },
      { data: 'QUJD', mimeType: 'image/png' },
    ])
  })

  it('OpenRouter', async () => {
    const originalFetch = global.fetch
    global.fetch = jest.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                images: [
                  { type: 'image_url', image_url: { url: 'https://cdn.example.com/out.png' } },
                  { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    ) as unknown as typeof fetch
    try {
      const result = await new OpenRouterImageProvider().generateImage(
        { prompt: 'a harbour', model: 'google/gemini-3-pro-image-preview' },
        'sk-or-test',
      )
      expect(safeFetch).toHaveBeenCalledTimes(1)
      expect(safeFetch.mock.calls[0][0]).toBe('https://cdn.example.com/out.png')
      expect(result.images).toEqual([
        { data: Buffer.from(PNG).toString('base64'), mimeType: 'image/png' },
        { data: 'QUJD', mimeType: 'image/jpeg' },
      ])
    } finally {
      global.fetch = originalFetch
    }
  })

  it('a failed download fails the image, naming the provider', async () => {
    safeFetch.mockRejectedValueOnce(Object.assign(new Error('refused'), { code: 'NETWORK' }))
    ;(OpenAI as unknown as jest.Mock).mockImplementation(() => ({
      images: { generate: jest.fn(async () => ({ data: [{ url: 'https://images.example.com/x.png' }] })) },
    }))
    await expect(
      new OpenAIImageProvider().generateImage({ prompt: 'x', model: 'dall-e-3' }, 'sk-test'),
    ).rejects.toThrow('Failed to download OpenAI image: refused')
  })
})

describe('decodeBase64Text', () => {
  it('decodes base64 text and leaves plain text alone', () => {
    expect(decodeBase64Text(Buffer.from('The ledger, page nine').toString('base64'))).toBe('The ledger, page nine')
    expect(decodeBase64Text('hello')).toBe('hello')
    expect(decodeBase64Text('x=1')).toBe('x=1')
  })

  it('is the one copy: no plugin defines its own', () => {
    const copies = readSourceFiles({ roots: ['plugins/dist'], extensions: ['.ts'] })
      .filter((f) => /function decodeBase64Text\b/.test(f.text))
      .map((f) => f.rel)
    expect(copies).toEqual([])
  })
})

describe('OpenRouter embeddings', () => {
  it('the manifest declares EMBEDDING_PROVIDER and the plugin exports the embedding part', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'plugins/dist/qtap-plugin-openrouter/manifest.json'), 'utf-8'),
    ) as { capabilities: string[] }
    expect(manifest.capabilities).toEqual(expect.arrayContaining(['LLM_PROVIDER', 'IMAGE_PROVIDER', 'EMBEDDING_PROVIDER']))
    expect(typeof openRouterPlugin.embedding?.createProvider).toBe('function')
    expect(openRouterPlugin.embedding?.getModels?.().length).toBeGreaterThan(0)
  })
})

describe('OpenAI embeddings on the shared client', () => {
  it('refuses a vector holding NaN, and carries the contract’s code on a refusal', async () => {
    const originalFetch = global.fetch
    const answers = [
      new Response(JSON.stringify({ data: [{ embedding: [0.1, null] }] }), { status: 200 }),
      new Response(JSON.stringify({ error: { message: 'Incorrect API key' } }), { status: 401 }),
    ]
    global.fetch = jest.fn(async () => answers.shift()!) as unknown as typeof fetch
    try {
      const provider = createOpenAIEmbeddingProvider()
      await expect(provider.generateEmbedding('a', 'text-embedding-3-small', 'sk-test')).rejects.toThrow(/OpenAI/)
      await expect(provider.generateEmbedding('a', 'text-embedding-3-small', 'sk-bad')).rejects.toMatchObject({
        code: 'AUTH',
        message: 'OpenAI embedding failed: Incorrect API key',
      })
    } finally {
      global.fetch = originalFetch
    }
  })
})
