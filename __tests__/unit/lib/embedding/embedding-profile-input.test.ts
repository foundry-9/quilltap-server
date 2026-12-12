/**
 * The embedding provider is an open string, as the text and image providers
 * are (#511). A third-party plugin that provides embeddings is listed in the
 * editor; its name must pass the request schemas and the stored entity, or
 * Save answers 400. Whether the provider is installed is the routes' question,
 * not the schema's.
 */

import { describe, it, expect } from '@jest/globals'
import {
  EmbeddingProfileCreateSchema,
  EmbeddingProfileUpdateSchema,
  EmbeddingProfileTestSchema,
} from '@/lib/embedding/embedding-profile-input'
import { EmbeddingProfileSchema } from '@/lib/schemas/profile.types'

const now = new Date().toISOString()

describe('embedding profile provider is an open string', () => {
  it.each(['OPENAI', 'OLLAMA', 'LLAMA_CPP', 'OPENROUTER', 'NANOGPT', 'BUILTIN'])(
    'still accepts the bundled provider %s',
    (provider) => {
      expect(EmbeddingProfileCreateSchema.safeParse({ name: 'x', provider, modelName: 'm' }).success).toBe(true)
    },
  )

  it('accepts a plugin provider on create', () => {
    const parsed = EmbeddingProfileCreateSchema.safeParse({ name: 'x', provider: 'VOYAGE', modelName: 'voyage-3' })
    expect(parsed.success).toBe(true)
  })

  it('accepts a plugin provider on update and on test', () => {
    expect(EmbeddingProfileUpdateSchema.safeParse({ provider: 'VOYAGE' }).success).toBe(true)
    expect(EmbeddingProfileTestSchema.safeParse({ provider: 'VOYAGE', modelName: 'voyage-3' }).success).toBe(true)
  })

  it('accepts a stored row whose provider a plugin supplies', () => {
    const parsed = EmbeddingProfileSchema.safeParse({
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      name: 'Voyage',
      provider: 'VOYAGE',
      modelName: 'voyage-3',
      createdAt: now,
      updatedAt: now,
    })
    expect(parsed.success).toBe(true)
  })

  it('trims the provider name', () => {
    const parsed = EmbeddingProfileCreateSchema.parse({ name: 'x', provider: '  VOYAGE  ', modelName: 'm' })
    expect(parsed.provider).toBe('VOYAGE')
  })

  it('refuses an empty or blank provider', () => {
    for (const provider of ['', '   ']) {
      const parsed = EmbeddingProfileCreateSchema.safeParse({ name: 'x', provider, modelName: 'm' })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0].message).toBe('Embedding provider is required')
      }
    }
  })
})
