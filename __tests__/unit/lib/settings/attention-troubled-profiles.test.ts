/**
 * `findTroubledProfiles` (`lib/settings/attention`).
 */

import { findTroubledProfiles } from '@/lib/settings/attention'

describe('findTroubledProfiles', () => {
  const providers = [
    { name: 'OPENAI', configRequirements: { requiresApiKey: true } },
    { name: 'OLLAMA', configRequirements: { requiresApiKey: false } },
  ]

  it('flags a vanished key, a required key never given, and an absent provider plugin', () => {
    const troubled = findTroubledProfiles({
      apiKeys: [{ id: 'k1', provider: 'OPENAI' }],
      providers,
      connectionProfiles: [
        { id: 'ok', name: 'Fine', provider: 'OPENAI', apiKeyId: 'k1' },
        { id: 'gone', name: 'Gone', provider: 'OPENAI', apiKeyId: 'k-deleted' },
        { id: 'none', name: 'Keyless', provider: 'OPENAI', apiKeyId: null },
        { id: 'local', name: 'Local', provider: 'OLLAMA' },
        { id: 'orphan', name: 'Orphan', provider: 'MISTRAL', apiKeyId: 'k1' },
      ],
      imageProfiles: [{ id: 'img', name: 'Painter', provider: 'OPENAI', apiKeyId: 'k-deleted' }],
      embeddingProfiles: [{ id: 'emb', name: 'Builtin', provider: 'BUILTIN' }],
    })
    expect(troubled.map((p) => p.id)).toEqual(['gone', 'none', 'orphan', 'img'])
  })

  it('says nothing until the keys have loaded', () => {
    expect(
      findTroubledProfiles({
        apiKeys: undefined,
        providers,
        connectionProfiles: [{ id: 'gone', name: 'Gone', provider: 'OPENAI', apiKeyId: 'x' }],
        imageProfiles: [],
        embeddingProfiles: [],
      }),
    ).toEqual([])
  })
})
