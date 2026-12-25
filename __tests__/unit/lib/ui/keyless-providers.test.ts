/** Which providers a profile picker must not flag for a missing API key. */

import { NO_KEYLESS, keylessProviderNames } from '@/lib/ui/keyless-providers'

describe('keylessProviderNames', () => {
  it('lists only providers that say they need no key', () => {
    const names = keylessProviderNames([
      { name: 'OLLAMA', configRequirements: { requiresApiKey: false } },
      { name: 'OPENAI_COMPATIBLE', configRequirements: { requiresApiKey: false, acceptsApiKey: true } },
      { name: 'OPENAI', configRequirements: { requiresApiKey: true } },
      { name: 'UNKNOWN' },
    ])
    expect([...names]).toEqual(['OLLAMA', 'OPENAI_COMPATIBLE'])
  })

  it('starts with none', () => {
    expect(NO_KEYLESS.size).toBe(0)
  })
})
