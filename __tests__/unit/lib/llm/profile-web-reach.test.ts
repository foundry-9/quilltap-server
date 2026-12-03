/**
 * Tests for profileCanSearchWeb — whether a connection profile can search the
 * web: the `search_web` tool needs the profile's permission and a configured
 * search provider; native web search needs neither.
 */

import { describe, it, expect } from '@jest/globals'
import { profileCanSearchWeb } from '@/lib/llm/profile-web-reach'

describe('profileCanSearchWeb', () => {
  it('searches through the tool when the profile permits it and a provider is configured', () => {
    expect(profileCanSearchWeb({ allowWebSearch: true }, { webSearchConfigured: true })).toBe(true)
  })

  it('cannot search through the tool without a configured provider', () => {
    expect(profileCanSearchWeb({ allowWebSearch: true }, { webSearchConfigured: false })).toBe(false)
  })

  it('cannot search when the profile does not permit it', () => {
    expect(profileCanSearchWeb({ allowWebSearch: false }, { webSearchConfigured: true })).toBe(false)
    expect(profileCanSearchWeb({}, { webSearchConfigured: true })).toBe(false)
  })

  it('searches natively with no provider and no tool permission', () => {
    expect(profileCanSearchWeb({ allowWebSearch: false, useNativeWebSearch: true }, { webSearchConfigured: false })).toBe(true)
  })
})
