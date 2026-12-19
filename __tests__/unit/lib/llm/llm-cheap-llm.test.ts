/**
 * Unit Tests for Cheap LLM Provider Selection
 * Tests lib/llm/cheap-llm.ts
 * Sprint 2: Memory System - Cheap LLM Support
 */

import { describe, it, expect } from '@jest/globals'
import {
  getCheapLLMProvider,
  getCheapestModel,
  resolveUncensoredCheapLLMSelection,
  profileParams,
  DEFAULT_CHEAP_LLM_CONFIG,
  type CheapLLMConfig,
  type CheapLLMSelection,
} from '@/lib/llm/cheap-llm'
import type { ConnectionProfile, Provider } from '@/lib/schemas/types'
import { createMockConnectionProfile } from '@/__tests__/unit/lib/fixtures/test-factories'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { getResolvedCheapModel } from '@/lib/llm/cheap-model-resolver'
import { isLocalProfileReachable } from '@/lib/llm/local-reachability'
import { providerServes } from '@/lib/plugins/provider-catalogue'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

// Anthropic names its cheap model at run time; stand in for the cached answer
jest.mock('@/lib/llm/cheap-model-resolver', () => ({
  getResolvedCheapModel: jest.fn((profile: { provider: string }) =>
    profile.provider === 'ANTHROPIC' ? 'claude-haiku-resolved' : null),
}))

// "Fallback to Local" asks whether a local profile's server is answering;
// each test says which are.
jest.mock('@/lib/llm/local-reachability', () => ({
  isLocalProfileReachable: jest.fn(() => false),
}))
const mockReachable = jest.mocked(isLocalProfileReachable)

// Whether a provider's plugin is loaded: this file registers none, so every
// provider is taken as loaded unless a test says otherwise (#628).
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  ...jest.requireActual('@/lib/plugins/provider-catalogue'),
  providerServes: jest.fn(() => true),
}))
const mockServes = jest.mocked(providerServes)

// A legacy row with no parameters blob at all; the type says it cannot happen,
// the profileParams tests below check that it is still handled.
const NO_PARAMETERS = undefined as unknown as Record<string, unknown>

// Helper to create a mock connection profile
function createMockProfile(
  id: string,
  provider: Provider,
  modelName: string,
  baseUrl?: string,
  isCheap?: boolean
): ConnectionProfile {
  return createMockConnectionProfile({
    id,
    name: `Test ${provider} Profile`,
    provider,
    modelName,
    baseUrl: baseUrl || null,
    apiKeyId: 'test-api-key-id',
    parameters: {},
    isDefault: false,
    isCheap: isCheap || false,
    tags: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  })
}

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

describe('Cheap LLM Provider Selection', () => {
  describe('getCheapestModel', () => {
    it('should return the run-time resolved model for Anthropic', () => {
      const profile = createMockProfile('p', 'ANTHROPIC', 'claude-sonnet-5-5')
      expect(getCheapestModel('ANTHROPIC', profile)).toBe('claude-haiku-resolved')
    })

    it('should return null for Anthropic when nothing is resolved and no profile is given', () => {
      expect(getCheapestModel('ANTHROPIC')).toBeNull()
    })

    it('should return the cheapest model for OpenAI', () => {
      const model = getCheapestModel('OPENAI')
      expect(model).toBe('gpt-4o-mini')
    })

    it('should return the cheapest model for Google', () => {
      const model = getCheapestModel('GOOGLE')
      expect(model).toBe('gemini-2.0-flash')
    })

    it('should return the cheapest model for Ollama', () => {
      const model = getCheapestModel('OLLAMA')
      expect(model).toBe('llama3.2:3b')
    })

    it('should return the cheapest model for OpenRouter', () => {
      const model = getCheapestModel('OPENROUTER')
      expect(model).toBe('openai/gpt-4o-mini')
    })

    it('should return the cheapest model for Grok', () => {
      const model = getCheapestModel('GROK')
      expect(model).toBe('grok-2-mini')
    })
  })

  describe('getCheapLLMProvider', () => {
    const anthropicProfile = createMockProfile(
      'anthropic-profile',
      'ANTHROPIC',
      'claude-sonnet-4-5-20250929'
    )

    const ollamaProfile = createMockProfile(
      'ollama-profile',
      'OLLAMA',
      'llama3.2:70b',
      'http://localhost:11434'
    )

    const cheapUserProfile = createMockProfile(
      'cheap-profile',
      'OPENAI',
      'gpt-4o-mini'
    )

    describe('defaultCheapProfileId (priority 1)', () => {
      it('should use the global default cheap profile when set', () => {
        const config: CheapLLMConfig = {
          strategy: 'PROVIDER_CHEAPEST',
          defaultCheapProfileId: 'cheap-profile',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, cheapUserProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OPENAI')
        expect(selection.modelName).toBe('gpt-4o-mini')
        expect(selection.connectionProfileId).toBe('cheap-profile')
      })

      it('should override USER_DEFINED strategy when defaultCheapProfileId is set', () => {
        const config: CheapLLMConfig = {
          strategy: 'USER_DEFINED',
          userDefinedProfileId: 'anthropic-profile',
          defaultCheapProfileId: 'cheap-profile',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, cheapUserProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OPENAI')
        expect(selection.connectionProfileId).toBe('cheap-profile')
      })

      it('should fall through to other strategies if defaultCheapProfileId not found', () => {
        const config: CheapLLMConfig = {
          strategy: 'PROVIDER_CHEAPEST',
          defaultCheapProfileId: 'non-existent-cheap-profile',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
      })
    })

    describe('PROVIDER_CHEAPEST strategy (default)', () => {
      it('should return the cheapest model for the current provider', () => {
        const selection = getCheapLLMProvider(anthropicProfile)

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
        expect(selection.connectionProfileId).toBe('anthropic-profile')
        expect(selection.isLocal).toBe(false)
      })

      it('should mark Ollama as local', () => {
        const selection = getCheapLLMProvider(ollamaProfile)

        expect(selection.provider).toBe('OLLAMA')
        expect(selection.isLocal).toBe(true)
        expect(selection.baseUrl).toBe('http://localhost:11434')
      })
    })

    describe('USER_DEFINED strategy', () => {
      it('should use the user-defined profile when available', () => {
        const config: CheapLLMConfig = {
          strategy: 'USER_DEFINED',
          userDefinedProfileId: 'cheap-profile',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, cheapUserProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OPENAI')
        expect(selection.modelName).toBe('gpt-4o-mini')
        expect(selection.connectionProfileId).toBe('cheap-profile')
      })

      it('should fall back to PROVIDER_CHEAPEST if user profile not found', () => {
        const config: CheapLLMConfig = {
          strategy: 'USER_DEFINED',
          userDefinedProfileId: 'non-existent-profile',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
      })
    })

    describe('isCheap profile flag (priority 3, User Defined only)', () => {
      // User Defined with no profile chosen: a cheap-flagged profile stands in.
      const userDefinedNoProfile: CheapLLMConfig = {
        strategy: 'USER_DEFINED',
        fallbackToLocal: true,
      }

      it('should use a profile marked as isCheap=true when User Defined has no profile', () => {
        const cheapOpenAIProfile = createMockProfile(
          'cheap-openai',
          'OPENAI',
          'gpt-4o-mini',
          undefined,
          true
        )

        const selection = getCheapLLMProvider(
          anthropicProfile,
          userDefinedNoProfile,
          [anthropicProfile, cheapOpenAIProfile]
        )

        expect(selection.provider).toBe('OPENAI')
        expect(selection.modelName).toBe('gpt-4o-mini')
        expect(selection.connectionProfileId).toBe('cheap-openai')
      })

      it('should prefer local Ollama profiles when marked as cheap', () => {
        const cheapOllamaProfile = createMockProfile(
          'cheap-ollama',
          'OLLAMA',
          'llama3.2:3b',
          'http://localhost:11434',
          true
        )
        const cheapOpenAIProfile = createMockProfile(
          'cheap-openai',
          'OPENAI',
          'gpt-4o-mini',
          undefined,
          true
        )

        const selection = getCheapLLMProvider(
          anthropicProfile,
          userDefinedNoProfile,
          [anthropicProfile, cheapOpenAIProfile, cheapOllamaProfile]
        )

        expect(selection.provider).toBe('OLLAMA')
        expect(selection.isLocal).toBe(true)
        expect(selection.connectionProfileId).toBe('cheap-ollama')
      })

      it('should use the first non-local cheap profile if no local cheap profile exists', () => {
        const cheapOpenAIProfile = createMockProfile(
          'cheap-openai',
          'OPENAI',
          'gpt-4o-mini',
          undefined,
          true
        )
        const cheapGoogleProfile = createMockProfile(
          'cheap-google',
          'GOOGLE',
          'gemini-2.0-flash',
          undefined,
          true
        )

        const selection = getCheapLLMProvider(
          anthropicProfile,
          userDefinedNoProfile,
          [anthropicProfile, cheapOpenAIProfile, cheapGoogleProfile]
        )

        // Should use the first cheap profile found
        expect(selection.provider).toBe('OPENAI')
        expect(selection.connectionProfileId).toBe('cheap-openai')
      })
    
      it('is ignored by Provider Cheapest — the strategy wins', () => {
        const cheapOllamaProfile = createMockProfile(
          'cheap-ollama',
          'OLLAMA',
          'qwen3.5:9b',
          'http://localhost:11434',
          true
        )

        const selection = getCheapLLMProvider(
          anthropicProfile,
          DEFAULT_CHEAP_LLM_CONFIG,
          [anthropicProfile, cheapOllamaProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
      })

      it('does not let a non-local cheap profile overrule Local First', () => {
        const cheapOpenAIProfile = createMockProfile(
          'cheap-openai',
          'OPENAI',
          'gpt-4o-mini',
          undefined,
          true
        )
        const ollamaProfile = createMockProfile(
          'ollama',
          'OLLAMA',
          'llama3.2:3b',
          'http://localhost:11434'
        )

        const selection = getCheapLLMProvider(
          anthropicProfile,
          { strategy: 'LOCAL_FIRST', fallbackToLocal: true },
          [anthropicProfile, cheapOpenAIProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OLLAMA')
        expect(selection.connectionProfileId).toBe('ollama')
      })

      it('still loses to a chosen User Defined profile', () => {
        const cheapOllamaProfile = createMockProfile(
          'cheap-ollama',
          'OLLAMA',
          'qwen3.5:9b',
          'http://localhost:11434',
          true
        )
        const chosen = createMockProfile('chosen', 'OPENAI', 'gpt-4o-mini')

        const selection = getCheapLLMProvider(
          anthropicProfile,
          { strategy: 'USER_DEFINED', userDefinedProfileId: 'chosen', fallbackToLocal: true },
          [anthropicProfile, cheapOllamaProfile, chosen]
        )

        expect(selection.connectionProfileId).toBe('chosen')
      })
    })

    describe('LOCAL_FIRST strategy', () => {
      it('should prefer Ollama when available', () => {
        const config: CheapLLMConfig = {
          strategy: 'LOCAL_FIRST',
          fallbackToLocal: true,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OLLAMA')
        expect(selection.modelName).toBe('llama3.2:70b')
        expect(selection.isLocal).toBe(true)
      })

      it('should fall back to PROVIDER_CHEAPEST if no Ollama profile', () => {
        const config: CheapLLMConfig = {
          strategy: 'LOCAL_FIRST',
          fallbackToLocal: true,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, cheapUserProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
      })
    })

    describe('fallbackToLocal option', () => {
      afterEach(() => {
        mockReachable.mockReset()
        mockReachable.mockReturnValue(false)
      })

      it('uses a local profile whose server is answering when fallbackToLocal is true', () => {
        mockReachable.mockImplementation(p => p.provider === 'OLLAMA')
        const config: CheapLLMConfig = {
          strategy: 'PROVIDER_CHEAPEST',
          fallbackToLocal: true,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OLLAMA')
        expect(selection.isLocal).toBe(true)
        expect(selection.connectionProfileId).toBe(ollamaProfile.id)
      })

      // #421: a local profile that exists but is switched off is passed over.
      it('keeps the provider\'s cheapest model when the local server is not answering', () => {
        const config: CheapLLMConfig = {
          strategy: 'PROVIDER_CHEAPEST',
          fallbackToLocal: true,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.modelName).toBe('claude-haiku-resolved')
        expect(mockReachable).toHaveBeenCalled()
      })

      it('LOCAL_FIRST takes a local profile without asking whether it answers', () => {
        const selection = getCheapLLMProvider(
          anthropicProfile,
          { strategy: 'LOCAL_FIRST', fallbackToLocal: false },
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('OLLAMA')
        expect(mockReachable).not.toHaveBeenCalled()
      })

      it('should not use Ollama if fallbackToLocal is false', () => {
        const config: CheapLLMConfig = {
          strategy: 'PROVIDER_CHEAPEST',
          fallbackToLocal: false,
        }

        const selection = getCheapLLMProvider(
          anthropicProfile,
          config,
          [anthropicProfile, ollamaProfile]
        )

        expect(selection.provider).toBe('ANTHROPIC')
        expect(selection.isLocal).toBe(false)
        expect(mockReachable).not.toHaveBeenCalled()
      })
    })
  })

  // #628: a local profile whose plugin is switched off is as if it did not
  // exist — the pick is the one a user with no local profile gets.
  describe('a local profile whose provider plugin is not loaded', () => {
    const anthropic = createMockProfile('anthropic-1', 'ANTHROPIC', 'claude-sonnet-5-5')
    const ollama = createMockProfile('ollama-1', 'OLLAMA', 'llama3.2:70b', 'http://localhost:11434')
    const cheapOllama = createMockProfile('ollama-cheap', 'OLLAMA', 'llama3.2:3b', 'http://localhost:11434', true)
    const cheapOpenAI = createMockProfile('openai-cheap', 'OPENAI', 'gpt-4o-mini', undefined, true)

    beforeEach(() => {
      mockServes.mockImplementation(provider => provider !== 'OLLAMA')
    })
    afterEach(() => {
      mockServes.mockReset()
      mockServes.mockReturnValue(true)
      mockReachable.mockReset()
      mockReachable.mockReturnValue(false)
    })

    it('Local First passes it over and picks as if there were no local profile', () => {
      const config: CheapLLMConfig = { strategy: 'LOCAL_FIRST', fallbackToLocal: true }
      const withOllama = getCheapLLMProvider(anthropic, config, [anthropic, ollama])
      const withoutLocal = getCheapLLMProvider(anthropic, config, [anthropic])

      expect(withOllama).toEqual(withoutLocal)
      expect(withOllama.provider).toBe('ANTHROPIC')
      expect(withOllama.isLocal).toBe(false)
    })

    it('User Defined skips a cheap-flagged local profile for the next cheap one', () => {
      const selection = getCheapLLMProvider(
        anthropic,
        { strategy: 'USER_DEFINED', fallbackToLocal: false },
        [anthropic, cheapOllama, cheapOpenAI]
      )

      expect(selection.connectionProfileId).toBe('openai-cheap')
      expect(selection.provider).toBe('OPENAI')
    })

    it('User Defined with that local profile chosen falls through as if it were missing', () => {
      const config: CheapLLMConfig = { strategy: 'USER_DEFINED', userDefinedProfileId: 'ollama-1', fallbackToLocal: false }
      const withOllama = getCheapLLMProvider(anthropic, config, [anthropic, ollama])
      const withoutLocal = getCheapLLMProvider(anthropic, config, [anthropic])

      expect(withOllama).toEqual(withoutLocal)
      expect(withOllama.provider).toBe('ANTHROPIC')
    })

    it('Fallback to Local does not take it even when its server answers', () => {
      mockReachable.mockReturnValue(true)
      const selection = getCheapLLMProvider(
        anthropic,
        { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true },
        [anthropic, ollama]
      )

      expect(selection.provider).toBe('ANTHROPIC')
    })

    it('still takes the local profile once its plugin is loaded', () => {
      mockServes.mockReturnValue(true)
      const selection = getCheapLLMProvider(
        anthropic,
        { strategy: 'LOCAL_FIRST', fallbackToLocal: true },
        [anthropic, ollama]
      )

      expect(selection.provider).toBe('OLLAMA')
    })
  })

  describe('DEFAULT_CHEAP_LLM_CONFIG', () => {
    it('should use PROVIDER_CHEAPEST strategy by default', () => {
      expect(DEFAULT_CHEAP_LLM_CONFIG.strategy).toBe('PROVIDER_CHEAPEST')
    })

    it('should enable fallbackToLocal by default', () => {
      expect(DEFAULT_CHEAP_LLM_CONFIG.fallbackToLocal).toBe(true)
    })
  })

  describe('resolveUncensoredCheapLLMSelection', () => {
    const standardSelection: CheapLLMSelection = {
      provider: 'OPENAI',
      modelName: 'gpt-4o-mini',
      connectionProfileId: 'standard-profile',
      isLocal: false,
    }

    const uncensoredProfile = createMockProfile(
      'uncensored-profile',
      'DEEPSEEK',
      'deepseek-chat'
    )
    // Add isDangerousCompatible to the uncensored profile
    ;(uncensoredProfile as any).isDangerousCompatible = true

    const unmoderatedPolicy = (uncensoredTextProfileId: string | null) =>
      resolveConciergeSettings(
        { conciergeSettings: { enabled: true, uncensoredTextProfileId } } as any,
        { conciergeMode: 'unmoderated' },
      )
    const unmoderatedWithProfile = unmoderatedPolicy('uncensored-profile')
    const offDutyPolicy = resolveConciergeSettings(
      { conciergeSettings: { enabled: false, uncensoredTextProfileId: 'uncensored-profile' } } as any,
      { conciergeMode: 'unmoderated' },
    )

    it('should return standard selection when chat is not dangerous', () => {
      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        false,
        unmoderatedWithProfile,
        [uncensoredProfile]
      )
      expect(result).toBe(standardSelection)
    })

    it('should return standard selection when the Concierge policy is undefined', () => {
      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        undefined,
        [uncensoredProfile]
      )
      expect(result).toBe(standardSelection)
    })

    it('should return standard selection when the Concierge is off duty', () => {
      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        offDutyPolicy,
        [uncensoredProfile]
      )
      expect(result).toBe(standardSelection)
    })

    it('should return uncensored selection when chat is dangerous and uncensored profile is configured', () => {
      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        unmoderatedWithProfile,
        [uncensoredProfile]
      )
      expect(result.provider).toBe('DEEPSEEK')
      expect(result.modelName).toBe('deepseek-chat')
      expect(result.connectionProfileId).toBe('uncensored-profile')
    })

    it('should find any isDangerousCompatible profile when no uncensored text profile is configured', () => {
      const settingsWithoutProfile = unmoderatedPolicy(null)

      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        settingsWithoutProfile,
        [uncensoredProfile]
      )
      expect(result.provider).toBe('DEEPSEEK')
      expect(result.connectionProfileId).toBe('uncensored-profile')
    })

    it('should return standard selection when no uncensored profiles exist (fail-open)', () => {
      const settingsWithoutProfile = unmoderatedPolicy(null)

      const standardProfile = createMockProfile('standard-profile', 'OPENAI', 'gpt-4o-mini')

      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        settingsWithoutProfile,
        [standardProfile]
      )
      expect(result).toBe(standardSelection)
    })

    it('should return standard selection when configured uncensored profile is not in available profiles', () => {
      const standardProfile = createMockProfile('standard-profile', 'OPENAI', 'gpt-4o-mini')

      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        unmoderatedWithProfile,
        [standardProfile] // uncensored-profile not in list
      )
      // Falls through to isDangerousCompatible scan, but standardProfile doesn't have it
      expect(result).toBe(standardSelection)
    })

    it('should return standard selection for a Moderated chat (the policy does not route direct)', () => {
      const moderated = resolveConciergeSettings(
        { conciergeSettings: { enabled: true, uncensoredTextProfileId: 'uncensored-profile' } } as any,
        { conciergeMode: 'moderated' },
      )

      const result = resolveUncensoredCheapLLMSelection(
        standardSelection,
        true,
        moderated,
        [uncensoredProfile]
      )
      expect(moderated.routeDirect).toBe(false)
      expect(result).toBe(standardSelection)
    })
  })
})

describe('profileParams', () => {
  it('returns the parameters blob untouched for non-Ollama providers', () => {
    const params = { temperature: 0.7, thinking: 'enabled' }
    expect(
      profileParams({ provider: 'DEEPSEEK', parameters: params, maxContext: 131072 })
    ).toBe(params)
  })

  it('injects num_ctx from maxContext for Ollama profiles', () => {
    expect(
      profileParams({
        provider: 'OLLAMA',
        parameters: { temperature: 0.7, max_tokens: 16384 },
        maxContext: 40960,
      })
    ).toEqual({ temperature: 0.7, max_tokens: 16384, num_ctx: 40960 })
  })

  it('injects num_ctx even when the profile has no parameters blob', () => {
    expect(profileParams({ provider: 'OLLAMA', parameters: NO_PARAMETERS, maxContext: 65536 }))
      .toEqual({ num_ctx: 65536 })
  })

  it('does not clobber an explicit num_ctx in the parameters blob', () => {
    expect(
      profileParams({ provider: 'OLLAMA', parameters: { num_ctx: 8192 }, maxContext: 65536 })
    ).toEqual({ num_ctx: 8192 })
  })

  it('asks Ollama for the default window when the profile states no Max Context (#770)', () => {
    // Never the server's own default: the window budgeted is the window loaded.
    expect(profileParams({ provider: 'OLLAMA', parameters: { temperature: 0.7 }, maxContext: null, modelName: 'some-unknown-9b' }))
      .toEqual({ temperature: 0.7, num_ctx: 8192 })
    expect(profileParams({ provider: 'OLLAMA', parameters: NO_PARAMETERS, maxContext: null, modelName: 'some-unknown-9b' }))
      .toEqual({ num_ctx: 8192 })
    // A table figure far above the default is not asked for unasked.
    expect(profileParams({ provider: 'OLLAMA', parameters: NO_PARAMETERS, maxContext: null, modelName: 'llama3.1:8b' }))
      .toEqual({ num_ctx: 8192 })
  })

  it('does not mutate the profile parameters object when injecting', () => {
    const params = { temperature: 0.7 }
    profileParams({ provider: 'OLLAMA', parameters: params, maxContext: 40960 })
    expect(params).toEqual({ temperature: 0.7 })
  })

  describe('cheap model not resolved yet', () => {
    it('uses the profile\'s own model under Provider Cheapest', () => {
      ;(getResolvedCheapModel as jest.Mock).mockReturnValueOnce(null)
      const profile = createMockProfile('p', 'ANTHROPIC', 'claude-sonnet-5-5')
      const selection = getCheapLLMProvider(profile, DEFAULT_CHEAP_LLM_CONFIG, [profile])
      expect(selection.provider).toBe('ANTHROPIC')
      expect(selection.modelName).toBe('claude-sonnet-5-5')
      expect(selection.connectionProfileId).toBe('p')
    })
  })
})
