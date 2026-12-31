/**
 * OPENAI_BASE_URL moves every request the OpenAI plugin makes: chat, the key
 * checks, the model lists, pictures, embeddings and moderation. The real SDK
 * client runs over a recorded `fetch`, so what is checked is the address each
 * request went to.
 */

import { readSourceFiles } from '../../helpers/source-tree'
import { createOpenAIEmbeddingProvider } from '@/plugins/dist/qtap-plugin-openai/embedding-provider'
import { OpenAIImageProvider } from '@/plugins/dist/qtap-plugin-openai/image-provider'
import { moderationPlugin } from '@/plugins/dist/qtap-plugin-openai/moderation-provider'
import { OpenAIProvider } from '@/plugins/dist/qtap-plugin-openai/provider'

// The suite's `openai` is a mock; this asks the package itself, by its path.
jest.mock('openai', () => jest.requireActual('../../../node_modules/openai/index.js'))

const ANSWERS: Record<string, unknown> = {
  '/embeddings': { data: [{ embedding: [0.1, 0.2] }] },
  '/moderations': { results: [{ flagged: false, categories: {}, category_scores: {} }] },
  '/models': { object: 'list', data: [{ id: 'gpt-4o' }, { id: 'gpt-image-1' }, { id: 'text-embedding-3-small' }] },
  '/images/generations': { created: 0, data: [{ b64_json: 'AAAA' }] },
  '/responses': { id: 'r', object: 'response', status: 'completed', model: 'gpt-4o', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } },
}

const originalFetch = global.fetch
const originalBaseUrl = process.env.OPENAI_BASE_URL
let requested: string[]

beforeEach(() => {
  requested = []
  delete process.env.OPENAI_BASE_URL
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    requested.push(url)
    const route = Object.keys(ANSWERS).find((end) => url.endsWith(end))
    return new Response(JSON.stringify(route ? ANSWERS[route] : { error: { message: 'no such route' } }), {
      status: route ? 200 : 404,
      headers: { 'Content-Type': 'application/json' },
    })
  }) as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
  if (originalBaseUrl === undefined) delete process.env.OPENAI_BASE_URL
  else process.env.OPENAI_BASE_URL = originalBaseUrl
})

const MESSAGES = [{ role: 'user' as const, content: 'Hello' }]
const drain = async (stream: AsyncIterable<unknown>) => { for await (const _ of stream) { /* only the address matters */ } }

const CALLS: Array<[string, string, () => Promise<unknown>]> = [
  ['a chat turn', '/responses', () => new OpenAIProvider().sendMessage({ messages: MESSAGES, model: 'gpt-4o' }, 'k')],
  ['a streamed chat turn', '/responses', () => drain(new OpenAIProvider().streamMessage({ messages: MESSAGES, model: 'gpt-4o' }, 'k'))],
  ['the key check', '/models', () => new OpenAIProvider().validateApiKey('k')],
  ['the chat model list', '/models', () => new OpenAIProvider().getAvailableModels('k')],
  ['a picture', '/images/generations', () => new OpenAIImageProvider().generateImage({ prompt: 'A lamp', model: 'gpt-image-1' }, 'k')],
  ['the image key check', '/models', () => new OpenAIImageProvider().validateApiKey('k')],
  ['the image model list', '/models', () => new OpenAIImageProvider().getAvailableModels('k')],
  ['an embedding', '/embeddings', () => createOpenAIEmbeddingProvider().generateEmbedding('hello', 'text-embedding-3-small', 'k')],
  ['a batch of embeddings', '/embeddings', () => createOpenAIEmbeddingProvider().generateBatchEmbeddings!(['hello'], 'text-embedding-3-small', 'k')],
  ['the embedding model list', '/models', () => createOpenAIEmbeddingProvider().getAvailableModels!('k')],
  ['moderation', '/moderations', () => moderationPlugin.moderate('some text', 'k')],
  ['the moderation key check', '/moderations', () => moderationPlugin.validateApiKey!('k')],
]

describe.each(CALLS)('%s', (_name, route, call) => {
  // A stream answered with plain JSON may end in an error; where it was asked is what counts.
  const asked = async () => {
    await call().catch(() => undefined)
    return requested
  }

  it('goes to OpenAI when OPENAI_BASE_URL is unset or blank', async () => {
    expect(await asked()).toEqual([`https://api.openai.com/v1${route}`])
    requested.length = 0
    process.env.OPENAI_BASE_URL = '  '
    expect(await asked()).toEqual([`https://api.openai.com/v1${route}`])
  })

  it('goes to OPENAI_BASE_URL when it is set', async () => {
    process.env.OPENAI_BASE_URL = 'http://gateway.test:8080/v1'
    expect(await asked()).toEqual([`http://gateway.test:8080/v1${route}`])
    requested.length = 0
    process.env.OPENAI_BASE_URL = ' http://gateway.test:8080/v1/ '
    expect(await asked()).toEqual([`http://gateway.test:8080/v1${route}`])
  })
})

describe('an address of the caller’s own', () => {
  it('wins over OPENAI_BASE_URL, for embeddings and moderation', async () => {
    process.env.OPENAI_BASE_URL = 'http://gateway.test:8080/v1'
    await createOpenAIEmbeddingProvider('https://proxy.example/v1/').generateEmbedding('hello', 'text-embedding-3-small', 'k')
    await moderationPlugin.moderate('some text', 'k', 'https://proxy.example/v1/')
    expect(requested).toEqual(['https://proxy.example/v1/embeddings', 'https://proxy.example/v1/moderations'])
  })
})

it('only base-url.ts names the address or reads the variable, and every client is given it', () => {
  const files = readSourceFiles({ roots: ['plugins/dist/qtap-plugin-openai'], extensions: ['.ts'] })
  const naming = files.filter(({ text }) => /['"`]https:\/\/api\.openai\.com|process\.env\.OPENAI_BASE_URL/.test(text))
  expect(naming.map(({ rel }) => rel)).toEqual(['plugins/dist/qtap-plugin-openai/base-url.ts'])
  const clients = files.flatMap(({ text }) => text.match(/\bopenAIClient\(\{.*$/gm) ?? [])
  expect(clients).toHaveLength(7)
  expect(clients.filter((line) => !line.includes('baseURL: openAIBaseUrl()'))).toEqual([])
})
