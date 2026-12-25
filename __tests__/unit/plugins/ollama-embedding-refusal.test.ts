/**
 * What an Ollama embedding refusal says: the server's words, whichever shape
 * they came in, and never "[object Object]" (#809).
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { OllamaEmbeddingProvider } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'

const originalFetch = global.fetch
let refusal: unknown
let status: number

beforeEach(() => {
  status = 400
  global.fetch = jest.fn(async (input: unknown) => {
    const path = new URL(String(input)).pathname
    if (path === '/api/show') return new Response('{}', { status: 200 })
    // 404 on the modern endpoint sends the call to the legacy one.
    if (path === '/api/embed' && status === 404) return new Response('{}', { status })
    return new Response(JSON.stringify(refusal), { status: status === 404 ? 400 : status, statusText: 'Bad Request' })
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = originalFetch
})

describe.each([
  ['/api/embed', 400],
  ['the legacy endpoint', 404],
])('a refusal from %s', (_name, answered) => {
  it.each([
    ['a string', { error: 'model not found' }, 'model not found'],
    ['an object with a message', { error: { message: 'No such path', type: 'x' } }, 'No such path'],
    ['an object without one', { error: { code: 7 } }, '{"code":7}'],
    ['nothing', {}, 'Bad Request'],
    ['null', null, 'Bad Request'],
  ])('carrying %s is told in words', async (_shape, body, words) => {
    status = answered
    refusal = body
    await expect(new OllamaEmbeddingProvider('http://attic.local').generateEmbedding('hello', 'nomic', '')).rejects.toThrow(
      `Ollama embedding failed: ${words}`,
    )
  })
})
