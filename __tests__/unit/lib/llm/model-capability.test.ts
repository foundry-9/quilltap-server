/**
 * Model capability: who may stand in for whom, and which of two profiles is
 * the stronger (#776).
 */

import { describe, it, expect } from '@jest/globals'

import {
  MODEL_CAPABILITIES,
  compareProfileStrength,
  getModelCapability,
  parseModelCapability,
  standInRefusal,
  type ProfileStrengthFields,
} from '@/lib/llm/model-capability'
import { ModelCapabilityEnum } from '@/lib/schemas/profile.types'

const p = (overrides: Partial<ProfileStrengthFields> = {}): ProfileStrengthFields => ({
  capability: null,
  modelClass: null,
  isCheap: false,
  ...overrides,
})

describe('MODEL_CAPABILITIES', () => {
  it('lists exactly the stored values, weakest first', () => {
    expect(MODEL_CAPABILITIES.map((level) => level.name)).toEqual(ModelCapabilityEnum.options)
    expect(MODEL_CAPABILITIES.map((level) => level.rank)).toEqual([0, 1, 2])
  })

  it('looks a level up by name and answers undefined for anything else', () => {
    expect(getModelCapability('flagship')?.label).toBe('Flagship')
    expect(getModelCapability('Deep')).toBeUndefined()
    expect(getModelCapability(null)).toBeUndefined()
  })

  it('parses a sent value, ignoring case and junk', () => {
    expect(parseModelCapability(' Workhorse ')).toBe('workhorse')
    expect(parseModelCapability('huge')).toBeNull()
    expect(parseModelCapability(2)).toBeNull()
    expect(parseModelCapability(undefined)).toBeNull()
  })
})

describe('standInRefusal', () => {
  it('refuses a cheap candidate for a profile that is not cheap, whatever else matches', () => {
    const failed = p({ capability: 'light', modelClass: 'Deep' })
    expect(standInRefusal(p({ capability: 'flagship', modelClass: 'Deep', isCheap: true }), failed)).toMatch(/cheap/)
  })

  it('lets a cheap candidate stand in for a cheap profile', () => {
    const failed = p({ modelClass: 'Deep', isCheap: true })
    expect(standInRefusal(p({ modelClass: 'Deep', isCheap: true }), failed)).toBeNull()
  })

  it('compares capability when both state one, and ignores the class', () => {
    const flagship = p({ capability: 'flagship', modelClass: 'Extended' })
    const lightWithHugeWindow = p({ capability: 'light', modelClass: 'Deep' })
    expect(standInRefusal(lightWithHugeWindow, flagship)).toMatch(/capability/)
    expect(standInRefusal(flagship, lightWithHugeWindow)).toBeNull()
    expect(standInRefusal(p({ capability: 'workhorse' }), p({ capability: 'workhorse', modelClass: 'Deep' }))).toBeNull()
  })

  it('falls back to the class when a capability is missing on either side', () => {
    expect(standInRefusal(p({ capability: 'flagship', modelClass: 'Standard' }), p({ modelClass: 'Deep' }))).toMatch(/model class/)
    expect(standInRefusal(p({ modelClass: 'Deep' }), p({ capability: 'flagship', modelClass: 'Standard' }))).toBeNull()
  })

  it('treats a missing class as unknown: a match against unknown, refused against known', () => {
    expect(standInRefusal(p(), p())).toBeNull()
    expect(standInRefusal(p(), p({ modelClass: 'Compact' }))).not.toBeNull()
    expect(standInRefusal(p({ modelClass: 'Deep' }), p())).not.toBeNull()
  })
})

describe('compareProfileStrength', () => {
  const order = (profiles: Array<ProfileStrengthFields & { id: string }>) =>
    [...profiles].sort(compareProfileStrength).map((profile) => profile.id)

  it('puts the more capable profile first, whatever its window', () => {
    expect(
      order([
        { id: 'light-deep', ...p({ capability: 'light', modelClass: 'Deep' }) },
        { id: 'flagship-extended', ...p({ capability: 'flagship', modelClass: 'Extended' }) },
        { id: 'workhorse', ...p({ capability: 'workhorse', modelClass: 'Expansive' }) },
      ])
    ).toEqual(['flagship-extended', 'workhorse', 'light-deep'])
  })

  it('sorts an unstated capability above Light and below Workhorse', () => {
    expect(
      order([
        { id: 'light', ...p({ capability: 'light' }) },
        { id: 'unstated', ...p() },
        { id: 'workhorse', ...p({ capability: 'workhorse' }) },
      ])
    ).toEqual(['workhorse', 'unstated', 'light'])
  })

  it('breaks a tie with not-cheap first, then the larger class', () => {
    expect(
      order([
        { id: 'cheap-deep', ...p({ modelClass: 'Deep', isCheap: true }) },
        { id: 'standard', ...p({ modelClass: 'Standard' }) },
        { id: 'deep', ...p({ modelClass: 'Deep' }) },
        { id: 'unclassed', ...p() },
      ])
    ).toEqual(['deep', 'standard', 'unclassed', 'cheap-deep'])
  })
})
