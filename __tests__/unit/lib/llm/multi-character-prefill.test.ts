import { describe, expect, it } from '@jest/globals'

import {
  DEFAULT_MULTI_CHARACTER_PREFILL,
  isClaudeModelName,
  profileUsesNamePrefill,
  refusesAssistantPrefill,
} from '@/lib/llm/multi-character-prefill'

describe('DEFAULT_MULTI_CHARACTER_PREFILL', () => {
  it('is off — the prose anchor is the default for every provider and model', () => {
    // A fresh instance's NanoGPT DeepSeek-V3.1 profile came out of the setup
    // wizard with the prefill on, and the opening greeting came back as
    // `<｜begin▁of▁sentence｜>` and scraped-web junk.
    expect(DEFAULT_MULTI_CHARACTER_PREFILL).toBe(false)
  })
})

describe('profileUsesNamePrefill', () => {
  it('honours an explicit true — the prefill is opt-in per profile', () => {
    expect(profileUsesNamePrefill({ multiCharacterPrefill: true })).toBe(true)
  })

  it('honours an explicit false', () => {
    expect(profileUsesNamePrefill({ multiCharacterPrefill: false })).toBe(false)
  })

  it('resolves a profile that never chose to the default (off)', () => {
    // Rows older than add-profile-multi-character-prefill-field-v1, and
    // profiles imported from a pre-4.9 bundle, arrive with null here.
    expect(profileUsesNamePrefill({ multiCharacterPrefill: null })).toBe(false)
    expect(profileUsesNamePrefill({})).toBe(false)
  })
})

describe('Claude through a gateway', () => {
  // The profile editor warns when the prefill is ticked on a model whose
  // provider refuses an assistant tail; the refusal travels with the model.
  it('recognises Claude model ids as each gateway spells them', () => {
    for (const model of [
      'anthropic/claude-sonnet-5',
      '~anthropic/claude-sonnet-latest',
      'anthropic/claude-sonnet-4.6:batch',
      'claude-sonnet-4-6',
      'us.anthropic.claude-opus-4-7',
      'Claude-3-Haiku',
    ]) {
      expect(isClaudeModelName(model)).toBe(true)
    }
  })

  it('does not mistake other models for Claude', () => {
    for (const model of ['openai/gpt-5-mini', 'claudette:7b', 'anthropic-ish-llama', '', null, undefined]) {
      expect(isClaudeModelName(model)).toBe(false)
    }
  })

  it('reports the refusal for the editor warning', () => {
    expect(refusesAssistantPrefill('ANTHROPIC')).toBe(true)
    expect(refusesAssistantPrefill('anthropic')).toBe(true)
    expect(refusesAssistantPrefill('OPENROUTER', 'anthropic/claude-sonnet-5')).toBe(true)
    expect(refusesAssistantPrefill('NANOGPT', 'claude-sonnet-4-6')).toBe(true)
    expect(refusesAssistantPrefill('OPENROUTER', 'openai/gpt-5-mini')).toBe(false)
    expect(refusesAssistantPrefill('NANOGPT', 'deepseek-ai/DeepSeek-V3.1')).toBe(false)
  })
})
