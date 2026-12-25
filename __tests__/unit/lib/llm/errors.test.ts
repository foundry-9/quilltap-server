/**
 * Unit Tests for LLM Error Types and Recovery Detection
 * Tests lib/llm/errors.ts
 * v2.7-dev: Recovery Service Error Types
 */

import { describe, it, expect } from '@jest/globals'
import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk'
import { pluginError } from '@quilltap/plugin-sdk/runtime'

// Define error class types inline
interface LLMProviderErrorType extends Error {
  provider: string
  originalError?: Error
}

interface TokenLimitErrorType extends LLMProviderErrorType {
  requestedTokens?: number
  maxTokens?: number
}

interface ContentLimitErrorType extends LLMProviderErrorType {
  limitType: string
  limitValue?: number
  maxValue?: number
}

type ContentLimitType = 'pdf_pages' | 'image_size' | 'file_size' | 'unknown'

// Import using require
const {
  LLMProviderError,
  TokenLimitError,
  ContentLimitError,
  isRateLimitError,
  isUsageLimitError,
  isTokenLimitError,
  isContentLimitError,
  isRecoverableRequestError,
  parseTokenLimitError,
  parseContentLimitError,
} = require('@/lib/llm/errors') as {
  LLMProviderError: new (provider: string, message: string, originalError?: Error) => LLMProviderErrorType
  TokenLimitError: new (provider: string, requestedTokens?: number, maxTokens?: number, message?: string) => TokenLimitErrorType
  ContentLimitError: new (provider: string, limitType: ContentLimitType, limitValue?: number, maxValue?: number, message?: string) => ContentLimitErrorType
  isRateLimitError: (error: unknown) => boolean
  isUsageLimitError: (error: unknown) => boolean
  isTokenLimitError: (error: unknown) => boolean
  isContentLimitError: (error: unknown) => boolean
  isRecoverableRequestError: (error: unknown) => boolean
  parseTokenLimitError: (error: unknown) => { requestedTokens?: number; maxTokens?: number }
  parseContentLimitError: (error: unknown) => { type: ContentLimitType; maxValue?: number; description?: string }
}

describe('LLM Error Types', () => {
  describe('LLMProviderError', () => {
    it('creates error with provider and message', () => {
      const error = new LLMProviderError('OpenAI', 'Something went wrong')
      expect(error.name).toBe('LLMProviderError')
      expect(error.provider).toBe('OpenAI')
      expect(error.message).toBe('Something went wrong')
    })

    it('stores original error', () => {
      const originalError = new Error('Original')
      const error = new LLMProviderError('Anthropic', 'Wrapped', originalError)
      expect(error.originalError).toBe(originalError)
    })
  })

  describe('TokenLimitError', () => {
    it('creates error with default message', () => {
      const error = new TokenLimitError('OpenAI')
      expect(error.name).toBe('TokenLimitError')
      expect(error.message).toBe('Prompt exceeds maximum token limit')
    })

    it('creates error with token counts in message', () => {
      const error = new TokenLimitError('OpenAI', 210000, 200000)
      expect(error.requestedTokens).toBe(210000)
      expect(error.maxTokens).toBe(200000)
      expect(error.message).toContain('210,000')
      expect(error.message).toContain('200,000')
    })

    it('creates error with custom message', () => {
      const error = new TokenLimitError('Anthropic', 150000, 100000, 'Custom message')
      expect(error.message).toBe('Custom message')
    })
  })

  describe('ContentLimitError', () => {
    it('creates error for PDF page limit', () => {
      const error = new ContentLimitError('Anthropic', 'pdf_pages', 150, 100)
      expect(error.name).toBe('ContentLimitError')
      expect(error.limitType).toBe('pdf_pages')
      expect(error.limitValue).toBe(150)
      expect(error.maxValue).toBe(100)
      expect(error.message).toContain('PDF page limit')
    })

    it('creates error for image size limit', () => {
      const error = new ContentLimitError('OpenAI', 'image_size', undefined, 20971520)
      expect(error.limitType).toBe('image_size')
      expect(error.message).toContain('image size limit')
    })

    it('creates error for file size limit', () => {
      const error = new ContentLimitError('Google', 'file_size', 52428800, 10485760)
      expect(error.limitType).toBe('file_size')
      expect(error.message).toContain('file size limit')
    })

    it('creates error with custom message', () => {
      const error = new ContentLimitError('OpenAI', 'unknown', undefined, undefined, 'Custom limit message')
      expect(error.message).toBe('Custom limit message')
    })
  })
})

describe('Error Detection Functions', () => {
  describe('a rate limit counted in tokens', () => {
    // The wording is made up to read like an over-long prompt: the kind and the status decide, not the words.
    const TOKENS = 'maximum tokens: the request would exceed the token limit'
    const { APIError } = jest.requireActual<{ APIError: { generate(status: number | undefined, body: object, message: undefined, headers: Headers): Error } }>('@anthropic-ai/sdk/core/error')
    const { APIError: OpenAIError } = jest.requireActual<{ APIError: typeof APIError }>('openai/core/error')
    const sdk = (from: typeof APIError, status: number | undefined, error: object) => from.generate(status, { error }, undefined, new Headers())

    it.each<[string, unknown]>([
      ['Anthropic, by status and type', sdk(APIError, 429, { type: 'rate_limit_error', message: TOKENS })],
      ['OpenAI, by status and code', sdk(OpenAIError, 429, { code: 'rate_limit_exceeded', type: 'tokens', message: TOKENS })],
      ['an error with a type and no status, as inside a stream', Object.assign(new Error(TOKENS), { type: 'rate_limit_error' })],
      ['Google, by status', Object.assign(new Error(`{"error":{"message":"${TOKENS}"}}`), { status: 429 })],
      ['a plugin’s code', Object.assign(new Error(TOKENS), { code: 'RATE_LIMIT' })],
      ['a plugin’s sentence', new Error(`OpenRouter API error: 429 - ${TOKENS}`)],
      ['a body without a status', new Error(`{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"${TOKENS}"}}`)],
      ['words alone', new Error(`Rate limit reached: ${TOKENS}`)],
    ])('%s', (_name, error) => {
      expect(isRateLimitError(error)).toBe(true)
      expect(isTokenLimitError(error)).toBe(false)
      expect(isRecoverableRequestError(error)).toBe(false)
    })

    it.each<[string, unknown]>([
      ['a prompt too long, by status', sdk(APIError, 400, { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' })],
      ['a number of tokens that happens to be 429', new Error('prompt is too long: 200,429 tokens > 200000 maximum')],
      ['Quilltap’s own', new TokenLimitError('OpenAI', 210000, 200000, 'rate limit')],
    ])('is not %s', (_name, error) => {
      expect(isRateLimitError(error)).toBe(false)
      expect(isTokenLimitError(error)).toBe(true)
    })

    it('another coded failure is not read for a size limit either', () => {
      expect(isRecoverableRequestError(Object.assign(new Error('invalid token: limit'), { code: 'AUTH' }))).toBe(false)
    })
  })

  describe('isUsageLimitError', () => {
    it.each<[string, unknown]>([
      ['Anthropic, a spend limit as a 400', Object.assign(new Error('400 You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.'), { status: 400, type: 'invalid_request_error' })],
      ['Anthropic, no credit', new Error('400 Your credit balance is too low to access the Anthropic API.')],
      ['OpenAI, by code', Object.assign(new Error('no'), { code: 'insufficient_quota' })],
      ['OpenAI, in words', new Error('You exceeded your current quota, please check your plan and billing details.')],
      ['a 402, by status', Object.assign(new Error('no'), { status: 402 })],
      ['a 402 that names tokens', new Error('OpenRouter API error: 402 - more credits needed; maximum of 100 tokens affordable')],
    ])('%s', (_name, error) => {
      expect(isUsageLimitError(error)).toBe(true)
      expect(isRecoverableRequestError(error)).toBe(false)
    })

    it.each<[string, unknown]>([
      ['a malformed request', new Error('400 Bad Request: unknown field')],
      ['a prompt too long', new Error('prompt is too long: 200,402 tokens > 200000 maximum')],
      ['Quilltap’s own size limit', new TokenLimitError('OpenAI', 210000, 200000, 'insufficient quota')],
    ])('is not %s', (_name, error) => {
      expect(isUsageLimitError(error)).toBe(false)
    })
  })

  describe('isTokenLimitError', () => {
    it('returns true for TokenLimitError instance', () => {
      const error = new TokenLimitError('OpenAI', 210000, 200000)
      expect(isTokenLimitError(error)).toBe(true)
    })

    it('detects OpenAI context length exceeded pattern', () => {
      const error = new Error('context_length_exceeded: maximum context length is 128000')
      expect(isTokenLimitError(error)).toBe(true)
    })

    it('detects Anthropic prompt too long pattern', () => {
      const error = new Error('prompt is too long: 210000 tokens > 200000 maximum')
      expect(isTokenLimitError(error)).toBe(true)
    })

    it('detects Google payload size pattern', () => {
      const error = new Error('request payload size exceeds the limit')
      expect(isTokenLimitError(error)).toBe(true)
    })

    it('detects generic token limit patterns', () => {
      expect(isTokenLimitError(new Error('token limit exceeded'))).toBe(true)
      expect(isTokenLimitError(new Error('input too long for this model'))).toBe(true)
      expect(isTokenLimitError(new Error('tokens exceeds maximum allowed'))).toBe(true)
    })

    it('returns false for non-token-limit errors', () => {
      expect(isTokenLimitError(new Error('Invalid API key'))).toBe(false)
      expect(isTokenLimitError(new Error('Rate limit exceeded'))).toBe(false)
      expect(isTokenLimitError(new Error('Network error'))).toBe(false)
    })

    it('handles string input', () => {
      expect(isTokenLimitError('context_length_exceeded')).toBe(true)
      expect(isTokenLimitError('regular error message')).toBe(false)
    })
  })

  describe('isContentLimitError', () => {
    it('returns true for ContentLimitError instance', () => {
      const error = new ContentLimitError('Anthropic', 'pdf_pages', 150, 100)
      expect(isContentLimitError(error)).toBe(true)
    })

    it('detects PDF page limit patterns', () => {
      expect(isContentLimitError(new Error('maximum of 100 PDF pages'))).toBe(true)
      expect(isContentLimitError(new Error('PDF has 150 pages, maximum is 100'))).toBe(true)
      expect(isContentLimitError(new Error('too many PDF pages'))).toBe(true)
    })

    it('detects image size limit patterns', () => {
      expect(isContentLimitError(new Error('image is too large'))).toBe(true)
      expect(isContentLimitError(new Error('image exceeds maximum dimensions'))).toBe(true)
    })

    it('detects file size limit patterns', () => {
      expect(isContentLimitError(new Error('file is too large'))).toBe(true)
      expect(isContentLimitError(new Error('file exceeds maximum size'))).toBe(true)
    })

    it('returns false for non-content-limit errors', () => {
      expect(isContentLimitError(new Error('Invalid API key'))).toBe(false)
      expect(isContentLimitError(new Error('Network error'))).toBe(false)
    })
  })

  describe('isRecoverableRequestError', () => {
    it('returns true for token limit errors', () => {
      expect(isRecoverableRequestError(new TokenLimitError('OpenAI'))).toBe(true)
      expect(isRecoverableRequestError(new Error('context_length_exceeded'))).toBe(true)
    })

    it('returns true for content limit errors', () => {
      expect(isRecoverableRequestError(new ContentLimitError('Anthropic', 'pdf_pages'))).toBe(true)
      expect(isRecoverableRequestError(new Error('maximum of 100 PDF pages'))).toBe(true)
    })

    it('returns false for non-recoverable errors', () => {
      expect(isRecoverableRequestError(pluginError(PLUGIN_ERROR_CODES.AUTH, 'Invalid or missing API key'))).toBe(false)
      expect(isRecoverableRequestError(pluginError(PLUGIN_ERROR_CODES.RATE_LIMIT, 'Rate limit exceeded'))).toBe(false)
      expect(isRecoverableRequestError(pluginError(PLUGIN_ERROR_CODES.NETWORK, 'Network error occurred'))).toBe(false)
      expect(isRecoverableRequestError(new Error('Unknown error'))).toBe(false)
    })
  })
})

describe('Error Parsing Functions', () => {
  describe('parseTokenLimitError', () => {
    it('parses token counts from "X tokens > Y maximum" pattern', () => {
      const error = new Error('210311 tokens > 200000 maximum context length')
      const result = parseTokenLimitError(error)
      expect(result.requestedTokens).toBe(210311)
      expect(result.maxTokens).toBe(200000)
    })

    it('parses max tokens from "maximum X tokens" pattern', () => {
      const error = new Error('maximum context length is 128000 tokens')
      const result = parseTokenLimitError(error)
      expect(result.maxTokens).toBe(128000)
    })

    it('returns empty object for unparseable error', () => {
      const error = new Error('Some generic error')
      const result = parseTokenLimitError(error)
      expect(result.requestedTokens).toBeUndefined()
      expect(result.maxTokens).toBeUndefined()
    })

    it('handles string input', () => {
      const result = parseTokenLimitError('150000 tokens > 100000 maximum')
      expect(result.requestedTokens).toBe(150000)
      expect(result.maxTokens).toBe(100000)
    })
  })

  describe('parseContentLimitError', () => {
    it('parses PDF page limit', () => {
      const error = new Error('maximum of 100 PDF pages allowed')
      const result = parseContentLimitError(error)
      expect(result.type).toBe('pdf_pages')
      expect(result.maxValue).toBe(100)
      expect(result.description).toContain('100 pages')
    })

    it('detects image size limit type', () => {
      const error = new Error('image is too large to process')
      const result = parseContentLimitError(error)
      expect(result.type).toBe('image_size')
    })

    it('detects file size limit type', () => {
      const error = new Error('file exceeds maximum size limit')
      const result = parseContentLimitError(error)
      expect(result.type).toBe('file_size')
    })

    it('returns unknown type for unparseable error', () => {
      const error = new Error('Some random error')
      const result = parseContentLimitError(error)
      expect(result.type).toBe('unknown')
    })
  })
})
