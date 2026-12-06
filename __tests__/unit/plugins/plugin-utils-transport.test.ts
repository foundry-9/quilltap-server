/**
 * @jest-environment node
 *
 * plugin-utils' fetch transport helpers, shared by the llama.cpp, Ollama and
 * OpenRouter plugins.
 */

import {
  assertFiniteEmbedding,
  openWithFirstByteTimeout,
  resolveProfileTimeoutMs,
} from '@/packages/plugin-utils/src/providers/transport'
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@/packages/plugin-utils/src/providers/request-budget'

describe('openWithFirstByteTimeout', () => {
  it('aborts a request that does not start answering in time', async () => {
    const open = (signal: AbortSignal) =>
      new Promise<string>((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    await expect(openWithFirstByteTimeout(5, open)).rejects.toThrow('aborted')
  })

  it('clears the timer once the request opens, so the body is not cut off', async () => {
    const controller = new AbortController()
    const result = await openWithFirstByteTimeout(10, async () => 'open', controller)
    expect(result).toBe('open')
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(controller.signal.aborted).toBe(false)
  })

  it('hands the caller\'s controller\'s signal to the request', async () => {
    const controller = new AbortController()
    let seen: AbortSignal | null = null
    await openWithFirstByteTimeout(1000, async (signal) => { seen = signal }, controller)
    expect(seen).toBe(controller.signal)
  })
})

describe('resolveProfileTimeoutMs', () => {
  it('reads seconds as a number or a numeric string', () => {
    expect(resolveProfileTimeoutMs({ profileParameters: { request_timeout_seconds: 30 } })).toBe(30_000)
    expect(resolveProfileTimeoutMs({ profileParameters: { request_timeout_seconds: '45' } })).toBe(45_000)
  })

  it('falls back for absent, empty, unparseable or non-positive values', () => {
    for (const value of [undefined, '', 'soon', 0, -5]) {
      expect(resolveProfileTimeoutMs({ profileParameters: { request_timeout_seconds: value } })).toBe(DEFAULT_REQUEST_TIMEOUT_MS)
    }
    expect(resolveProfileTimeoutMs({}, 1234)).toBe(1234)
  })
})

describe('assertFiniteEmbedding', () => {
  it('accepts a non-empty array of finite numbers', () => {
    expect(() => assertFiniteEmbedding([0.1, -2, 3], 'Ollama')).not.toThrow()
  })

  it('refuses a missing or empty answer, naming the provider', () => {
    expect(() => assertFiniteEmbedding(undefined, 'llama.cpp')).toThrow('No embedding returned from llama.cpp')
    expect(() => assertFiniteEmbedding([], 'Ollama')).toThrow('No embedding returned from Ollama')
  })

  it('refuses a NaN, an Infinity or a non-number', () => {
    for (const bad of [[1, Number.NaN], [Number.POSITIVE_INFINITY], [1, '2']]) {
      expect(() => assertFiniteEmbedding(bad, 'Ollama')).toThrow('Ollama returned a non-finite (NaN/Inf) embedding')
    }
  })
})
