/**
 * What an embedding failure means for its text (S4.P3). The messages are the
 * ones the providers, the embedding service and the embedding jobs really give;
 * the "not set up" ones are taken from the service itself, so a reworded one
 * fails here rather than turning into an outage.
 */

jest.unmock('@/lib/embedding/embedding-service')
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { createEmbeddingProvider: jest.fn(() => ({})), getProvider: jest.fn(() => ({ config: { requiresApiKey: true } })) },
}))

import { embeddingFailureKind } from '@/lib/embedding/failure-kind'
import { EmbeddingError, generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { getRepositories } from '@/lib/repositories/factory'
import { defineFence } from '../../../helpers/fence'

it.each([
  "This model's maximum context length is 8192 tokens, however you requested 9001 tokens",
  'Ollama embedding failed: the input length exceeds the context length',
  'llama.cpp API error: 500 input is too large to process. increase the physical batch size',
  'Cannot embed empty input',
  'json: unsupported value: NaN',
  'Ollama returned a non-finite (NaN/Inf) embedding',
  'Embedding dimension mismatch: 768 vs 1024',
  // Other words for a text that is too long.
  "400 This model's maximum input length is 8192 tokens",
  "Invalid 'input': maximum input length is 8192 tokens.",
  'The input is too long for this model',
  'Input string is too long',
  'The input you provided is too long for this model',
  'Input sequence is too long: 600 > 512',
  'Input text is too long. Max input tokens: 8192',
  'Input id 0 has too many tokens. Max is 8192',
  'Input validation error: `inputs` must have less than 512 tokens. Given: 600',
  'The input token count (9000) exceeds the maximum number of tokens allowed (2048).',
  "The text has too many tokens and does not fit into the model's context window",
  'Input id 0 has 9000 tokens, exceeding max 8192 tokens',
  '413 Request Entity Too Large',
  // As the embedding job stores its own two refusals.
  'Empty input — nothing to embed',
  'Oversize: 200000 chars exceeds 131072-char cap',
])('permanent: %s', (message) => {
  expect(embeddingFailureKind(message)).toBe('permanent')
  expect(embeddingFailureKind(new EmbeddingError(message))).toBe('permanent')
})

it.each([
  'Request timed out.',
  'fetch failed',
  'connect ECONNREFUSED 127.0.0.1:11434',
  '429 Too many requests',
  // Said of how much is asked in a time, and not of the text.
  '429 Too many tokens, please wait before trying again.',
  'Your input has too many tokens per minute',
  'Rate limit reached: input tokens exceeds the maximum number of tokens per minute',
  'Rate limit: the input is too long for your quota today',
  'The request took too long',
  'Input processing took too long',
  'The input queue is too long',
  'Your organization has used 9000 tokens, exceeding max 8192 tokens per minute',
  '402 Payment required',
  "400 Invalid 'input'",
  'getaddrinfo ENOTFOUND api.example.com',
  'NanoGPT API error: 503 down for maintenance',
  '401 Incorrect API key provided',
  'database is locked',
  // Not permanent: a 200 answer that holds no data gives this too, such as a
  // gateway's error body, and "permanent" would drop a turn's memories in an outage.
  'No embedding returned from Ollama',
  '',
])('passing: %s', (message) => {
  expect(embeddingFailureKind(new Error(message))).toBe('passing')
})

it('passing: a failure with nothing to say', () => {
  expect(embeddingFailureKind(undefined)).toBe('passing')
})

describe('not set up, in the words of the embedding service', () => {
  const kindWith = async (profile: object | null, profileId?: string) => {
    jest.mocked(getRepositories).mockReturnValue({
      embeddingProfiles: { findDefault: async () => profile, findById: async () => null },
      tfidfVocabularies: { findByProfileId: async () => null },
      connections: { findApiKeyById: async () => null },
    } as never)
    const error = await generateEmbeddingForUser('text', profileId, profileId ? { strictProfile: true } : {}).then(() => null, (e: unknown) => e)
    expect(error).toBeInstanceOf(EmbeddingError)
    return embeddingFailureKind(error)
  }

  it.each([
    ['no profile', null, undefined],
    ['no key', { id: 'p', provider: 'OPENAI', apiKeyId: null }, undefined],
    ['a key that is gone', { id: 'p', provider: 'OPENAI', apiKeyId: 'k' }, undefined],
    ['an unfitted vocabulary', { id: 'p', provider: 'BUILTIN' }, undefined],
    ['a named profile that is gone', null, 'p-gone'],
  ])('%s', async (_what, profile, profileId) => {
    expect(await kindWith(profile, profileId)).toBe('not-set-up')
  })
})

// The SQL of reconcile-conversation-rendering asks something else: which chunks were too long.
defineFence({
  name: "judging an embedding failure's message",
  door: 'embeddingFailureKind (lib/embedding/failure-kind.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/embedding/embedding-service.ts', 'server/main.ts'],
  find: /cannot embed empty input|empty input\\b|isPermanentEmbeddingError|non-finite\/|not yet fitted\//i,
  allowed: { 'lib/embedding/failure-kind.ts': 'the door itself' },
  catches: ['if (/\\bempty input\\b/i.test(message)) return', 'if (isPermanentEmbeddingError(error)) return'],
  passes: ["if (embeddingFailureKind(error) === 'text') return", "const reason = 'Empty input: nothing to embed'"],
})
