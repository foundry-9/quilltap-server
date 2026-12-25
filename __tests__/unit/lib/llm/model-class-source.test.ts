/**
 * Model classes: deriving a class from limits, judging a class with no record
 * of where it came from, and settling the source a write records (#776).
 */

import { describe, it, expect } from '@jest/globals'

import {
  MODEL_CLASSES,
  deriveModelClass,
  judgeUnsourcedModelClass,
  settleModelClassSource,
} from '@/lib/llm/model-classes'

describe('judgeUnsourcedModelClass', () => {
  it('re-derives a class the old table derived from the stored limits', () => {
    // 262,144 tokens was Deep before Expansive existed.
    expect(judgeUnsourcedModelClass({ modelClass: 'Deep', maxContext: 262_144, maxTokens: 32_768 })).toEqual({
      modelClass: 'Expansive',
      modelClassSource: 'derived',
    })
  })

  it('marks a class the current table derives as derived, unchanged', () => {
    expect(judgeUnsourcedModelClass({ modelClass: 'Expansive', maxContext: 262_144, maxTokens: 32_768 })).toEqual({
      modelClass: 'Expansive',
      modelClassSource: 'derived',
    })
    expect(judgeUnsourcedModelClass({ modelClass: 'Deep', maxContext: 1_000_000, maxTokens: 64_000 })).toEqual({
      modelClass: 'Deep',
      modelClassSource: 'derived',
    })
  })

  it('keeps a class the limits do not derive, as chosen by hand', () => {
    expect(judgeUnsourcedModelClass({ modelClass: 'Compact', maxContext: 262_144, maxTokens: 32_768 })).toEqual({
      modelClass: 'Compact',
      modelClassSource: 'chosen',
    })
  })

  it.each([
    [{ modelClass: 'Deep', maxContext: null, maxTokens: 8192 }],
    [{ modelClass: 'Deep', maxContext: 200_000, maxTokens: undefined }],
    [{ modelClass: 'Deep', maxContext: 0, maxTokens: 8192 }],
  ])('keeps the class with its source unknown when a limit is missing: %p', (stored) => {
    expect(judgeUnsourcedModelClass(stored)).toEqual({ modelClass: 'Deep', modelClassSource: null })
  })

  it('has nothing to record for a profile with no class', () => {
    expect(judgeUnsourcedModelClass({ modelClass: null, maxContext: 200_000, maxTokens: 8192 })).toEqual({
      modelClass: null,
      modelClassSource: null,
    })
  })

  it('agrees with deriveModelClass for every class at its own limits', () => {
    for (const mc of MODEL_CLASSES) {
      expect(deriveModelClass(mc.maxContext, mc.maxOutput)).toBe(mc.name)
      expect(judgeUnsourcedModelClass({ modelClass: mc.name, maxContext: mc.maxContext, maxTokens: mc.maxOutput })).toEqual({
        modelClass: mc.name,
        modelClassSource: 'derived',
      })
    }
  })
})

describe('settleModelClassSource', () => {
  describe('on create', () => {
    it('records a class sent with no source as chosen', () => {
      expect(settleModelClassSource({ modelClass: 'Deep' }, null)).toBe('chosen')
    })

    it('takes a source sent with the class', () => {
      expect(settleModelClassSource({ modelClass: 'Deep', modelClassSource: 'derived' }, null)).toBe('derived')
    })

    it('records no source with no class, even when one was sent', () => {
      expect(settleModelClassSource({}, null)).toBeNull()
      expect(settleModelClassSource({ modelClass: null, modelClassSource: 'derived' }, null)).toBeNull()
    })
  })

  describe('on update', () => {
    const derived = { modelClass: 'Expansive' }

    it('leaves the stored source alone when the class is not written', () => {
      expect(settleModelClassSource({}, derived)).toBeUndefined()
    })

    it('leaves the stored source alone when the same class is written with no source', () => {
      expect(settleModelClassSource({ modelClass: 'Expansive' }, derived)).toBeUndefined()
      expect(settleModelClassSource({ modelClass: 'Expansive', modelClassSource: null }, derived)).toBeUndefined()
    })

    it('records a changed class with no source as chosen', () => {
      expect(settleModelClassSource({ modelClass: 'Deep' }, derived)).toBe('chosen')
      expect(settleModelClassSource({ modelClass: 'Deep', modelClassSource: null }, derived)).toBe('chosen')
    })

    it('takes a source sent with the write', () => {
      expect(settleModelClassSource({ modelClass: 'Deep', modelClassSource: 'derived' }, derived)).toBe('derived')
      expect(settleModelClassSource({ modelClassSource: 'chosen' }, derived)).toBe('chosen')
    })

    it('clears the source when the class is cleared', () => {
      expect(settleModelClassSource({ modelClass: null }, derived)).toBeNull()
    })

    it('refuses a source for a profile with no class', () => {
      expect(settleModelClassSource({ modelClassSource: 'derived' }, { modelClass: null })).toBeNull()
    })
  })
})
