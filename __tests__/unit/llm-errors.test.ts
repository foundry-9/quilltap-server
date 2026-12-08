/**
 * Unit Tests for LLM Error Handling
 * Tests lib/llm/errors.ts
 * Phase 0.7: Multi-Provider Support
 */

import { describe, it, expect } from '@jest/globals'
import { LLMProviderError } from '@/lib/llm/errors'

describe('LLM Error Classes', () => {
  describe('LLMProviderError', () => {
    it('should create error with provider and message', () => {
      const error = new LLMProviderError('OPENAI', 'Test error')

      expect(error).toBeInstanceOf(Error)
      expect(error).toBeInstanceOf(LLMProviderError)
      expect(error.provider).toBe('OPENAI')
      expect(error.message).toBe('Test error')
      expect(error.name).toBe('LLMProviderError')
    })

    it('should store original error', () => {
      const originalError = new Error('Original')
      const error = new LLMProviderError('ANTHROPIC', 'Wrapped error', originalError)

      expect(error.originalError).toBe(originalError)
    })
  })
})
