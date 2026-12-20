/**
 * The seeding rules for connection-profile columns an older archive cannot
 * carry. Both backup restore and `.qtap` import go through this helper, so a
 * change here moves both paths at once — which is the point of it existing.
 */

import { seedLegacyConnectionProfileFields } from '@/lib/llm/connection-profile-legacy-fields'
import { profileUsesNamePrefill } from '@/lib/llm/multi-character-prefill'
import type { ConnectionProfile } from '@/lib/schemas/types'

// The helper returns the type it is given; the tests read the seeded columns.
const seed = (profile: Partial<ConnectionProfile>): Partial<ConnectionProfile> =>
  seedLegacyConnectionProfileFields(profile)

describe('seedLegacyConnectionProfileFields', () => {
  describe('supportsImageUpload (4.3+, DEFAULT 0)', () => {
    it.each(['OPENAI', 'ANTHROPIC', 'GOOGLE', 'GROK'])(
      'seeds true for %s, which had the capability before the flag existed',
      (provider) => {
        expect(seed({ provider }).supportsImageUpload).toBe(true)
      }
    )

    it.each(['OLLAMA', 'OPENROUTER', 'CUSTOM'])(
      'seeds false for %s, which did not',
      (provider) => {
        expect(seed({ provider }).supportsImageUpload).toBe(false)
      }
    )

    it('never overrides a stored false on an image-capable provider', () => {
      const seeded = seed({ provider: 'OPENAI', supportsImageUpload: false })
      expect(seeded.supportsImageUpload).toBe(false)
    })

    it('never overrides a stored true on a provider outside the historic map', () => {
      const seeded = seed({ provider: 'OLLAMA', supportsImageUpload: true })
      expect(seeded.supportsImageUpload).toBe(true)
    })

    it.each(['openai', 'Anthropic', 'gOoGlE'])(
      'matches %s case-insensitively',
      (provider) => {
        // ProviderEnum is z.string().min(1) — a plugin-supplied id, not a closed
        // enum — so an archive can carry any casing. An exact-case match would
        // quietly seed these to false and strip vision from a profile that had it.
        expect(seed({ provider }).supportsImageUpload).toBe(true)
      }
    )

    it('seeds false rather than throwing when the archive carries no provider', () => {
      expect(seed({}).supportsImageUpload).toBe(false)
    })

    it.each([
      ['a number', 42],
      ['a boolean', true],
      ['an object', { name: 'openai' }],
      ['an array', ['openai']],
    ])('seeds false rather than throwing when the provider is %s (bug 105)', (_label, provider) => {
      // A bundle is untrusted data. `??` guards only null/undefined, so
      // anything else reached `.toUpperCase` and threw a TypeError out of a
      // helper the import loop called outside its per-item try — one bad
      // record aborted the whole import.
      const seeded = seed({ provider } as never)
      expect(seeded.supportsImageUpload).toBe(false)
    })
  })

  describe('multiCharacterPrefill (4.9+, DEFAULT 1)', () => {
    it('seeds an explicit null so the column reads as "never chosen"', () => {
      // Absent would let SQLite's DEFAULT 1 decide; null is the tri-state's
      // third value and the only one profileUsesNamePrefill() defers on.
      const seeded = seed({ provider: 'ANTHROPIC' })
      expect(seeded.multiCharacterPrefill).toBeNull()
    })

    it('leaves an unset profile resolving to the default (prefill off), whatever the provider', () => {
      // Not the table's DEFAULT 1, which nobody picked.
      expect(profileUsesNamePrefill(seed({ provider: 'ANTHROPIC' }))).toBe(false)
      expect(profileUsesNamePrefill(seed({ provider: 'OPENAI' }))).toBe(false)
    })

    it.each([true, false])('never overrides a stored %s', (stored) => {
      const seeded = seed({
        provider: 'ANTHROPIC',
        multiCharacterPrefill: stored,
      })
      expect(seeded.multiCharacterPrefill).toBe(stored)
      expect(profileUsesNamePrefill(seeded)).toBe(stored)
    })

    it('never overrides a stored null', () => {
      const seeded = seed({
        provider: 'OPENAI',
        multiCharacterPrefill: null,
      })
      expect(seeded.multiCharacterPrefill).toBeNull()
    })
  })

  describe('maxImagesPerRequest (4.12+, DEFAULT 4)', () => {
    it('seeds the default cap for an archive that predates the column', () => {
      expect(seed({ provider: 'OPENAI' }).maxImagesPerRequest).toBe(4)
    })

    it('never overrides a stored cap', () => {
      expect(
        seed({ provider: 'OPENAI', maxImagesPerRequest: 10 }).maxImagesPerRequest
      ).toBe(10)
    })
  })

  describe('toolResultVerbatimTurns (4.13+, DEFAULT 3)', () => {
    it('seeds the previous fixed window for an archive that predates the column', () => {
      expect(seed({ provider: 'ANTHROPIC' }).toolResultVerbatimTurns).toBe(3)
    })

    it('never overrides a stored window, including 0 (never elide)', () => {
      expect(
        seed({ provider: 'ANTHROPIC', toolResultVerbatimTurns: 0 }).toolResultVerbatimTurns
      ).toBe(0)
    })
  })

  describe('usage ledgers (4.14.2)', () => {
    it('maps the old combined total to the chat ledger and drops the old keys', () => {
      const seeded = seed({
        provider: 'OPENAI',
        totalTokens: 1500,
        totalPromptTokens: 1000,
        totalCompletionTokens: 500,
        messageCount: 12,
      } as never) as Record<string, unknown>
      expect(seeded).toMatchObject({ chatCallCount: 12, chatPromptTokens: 1000, chatCompletionTokens: 500 })
      for (const key of ['totalTokens', 'totalPromptTokens', 'totalCompletionTokens', 'messageCount']) {
        expect(seeded).not.toHaveProperty(key)
      }
    })

    it('keeps ledgers an archive already carries', () => {
      const seeded = seed({ provider: 'OPENAI', chatCallCount: 3, messageCount: 99 } as never)
      expect(seeded.chatCallCount).toBe(3)
    })

    it('reads junk as zero', () => {
      const seeded = seed({ provider: 'OPENAI', messageCount: 'lots' } as never)
      expect(seeded.chatCallCount).toBe(0)
    })
  })

  describe('capability and the class source (4.21)', () => {
    it('seeds an unstated capability and judges a class from the limits beside it', () => {
      // Derived under the table before Expansive: re-derived.
      expect(seed({ provider: 'OPENAI', modelClass: 'Deep', maxContext: 262_144, maxTokens: 32_768 })).toMatchObject({
        capability: null,
        modelClass: 'Expansive',
        modelClassSource: 'derived',
      })
      // The editor saved the output limit in `parameters`.
      expect(
        seed({ provider: 'OPENAI', modelClass: 'Deep', maxContext: 262_144, parameters: { max_tokens: 16_000 } })
      ).toMatchObject({ modelClass: 'Expansive', modelClassSource: 'derived' })
    })

    it('keeps a class the limits do not derive as chosen, and one it cannot judge as unknown', () => {
      expect(seed({ provider: 'OPENAI', modelClass: 'Compact', maxContext: 262_144, maxTokens: 32_768 })).toMatchObject({
        modelClass: 'Compact',
        modelClassSource: 'chosen',
      })
      expect(seed({ provider: 'OPENAI', modelClass: 'Extended' })).toMatchObject({
        modelClass: 'Extended',
        modelClassSource: null,
      })
      expect(seed({ provider: 'OPENAI' }).modelClassSource).toBeNull()
    })

    it('never overrides what a 4.21 archive carries', () => {
      const seeded = seed({
        provider: 'OPENAI',
        modelClass: 'Deep',
        modelClassSource: 'chosen',
        capability: 'light',
        maxContext: 262_144,
        maxTokens: 32_768,
      })
      expect(seeded).toMatchObject({ modelClass: 'Deep', modelClassSource: 'chosen', capability: 'light' })
      expect(seed({ provider: 'OPENAI', modelClass: 'Deep', modelClassSource: null, maxContext: 262_144, maxTokens: 32_768 }))
        .toMatchObject({ modelClass: 'Deep', modelClassSource: null })
    })
  })

  it('returns a copy and leaves the archive record untouched', () => {
    const archived = { provider: 'OPENAI', name: 'A Profile' }
    const seeded = seed(archived)

    expect(seeded).not.toBe(archived)
    expect(archived).toEqual({ provider: 'OPENAI', name: 'A Profile' })
    expect(seeded).toMatchObject({ provider: 'OPENAI', name: 'A Profile' })
  })
})
