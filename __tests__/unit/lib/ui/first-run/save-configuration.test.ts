/**
 * Writing a chosen AI stack: which profiles are created, updated or left, under
 * what names, with which keys and addresses, and the background-model strategy.
 */

import {
  existingProfilesFrom,
  profileAddressesAfterSave,
  saveStackConfiguration,
  type StackSaveInput,
} from '@/lib/ui/first-run/save-configuration'

const realFetch = global.fetch
let calls: Array<{ method: string; url: string; body: Record<string, unknown> }>
let refuse: string | null

beforeEach(() => {
  calls = []
  refuse = null
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(init.body as string) : {} })
    if (refuse && url.startsWith(refuse)) {
      return { ok: false, status: 409, statusText: 'x', json: async () => ({ error: 'Name taken' }) }
    }
    return { ok: true, status: 200, json: async () => ({ id: 'new-id', profile: { id: 'new-id' } }) }
  }) as unknown as typeof fetch
})
afterEach(() => {
  global.fetch = realFetch
})

function input(over: Partial<StackSaveInput> = {}): StackSaveInput {
  return {
    providerDisplayName: (id) => ({ ACME: 'Acme', LOCAL: 'Local' })[id] ?? id,
    apiKeyIds: { ACME: 'key-1' },
    baseUrls: { LOCAL: 'http://localhost:9' },
    chatConfig: { provider: 'ACME', model: 'big' },
    cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
    embeddingConfig: null,
    imageConfig: null,
    existingProfiles: {},
    takenProfileNames: { connection: [], embedding: [], image: [] },
    ...over,
  }
}

const made = () => calls.map((c) => `${c.method} ${c.url}`)
const bodyOf = (method: string, url: string) => calls.find((c) => c.method === method && c.url === url)!.body

describe('a first set-up', () => {
  it('creates the default chat profile and records the strategy', async () => {
    await saveStackConfiguration(input())
    expect(made()).toEqual(['POST /api/v1/connection-profiles', 'PUT /api/v1/settings/chat'])
    expect(calls[0].body).toMatchObject({
      name: 'Acme - big',
      provider: 'ACME',
      modelName: 'big',
      apiKeyId: 'key-1',
      baseUrl: null,
      isDefault: true,
      isCheap: false,
    })
    expect(calls[1].body).toEqual({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' } })
  })

  it('sends only the Cheap LLM fields it decides, not the ones it read (S2.P25, L366)', async () => {
    const cheapLLMSettings = { strategy: 'LOCAL_FIRST' as const, defaultCheapProfileId: 'd-1', outfitSelectionProfileId: 'o-1', fallbackToLocal: false }
    await saveStackConfiguration(input({ cheapLLMSettings }))
    expect(bodyOf('PUT', '/api/v1/settings/chat')).toEqual({
      cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', defaultCheapProfileId: null },
    })
  })

  it('creates a manual background profile and points the strategy at it', async () => {
    await saveStackConfiguration(
      input({ cheapConfig: { strategy: 'USER_DEFINED', provider: 'LOCAL', model: 'small' } }),
    )
    expect(calls[1].body).toMatchObject({
      name: 'Cheap - Local - small',
      provider: 'LOCAL',
      modelName: 'small',
      apiKeyId: null,
      baseUrl: 'http://localhost:9',
      isCheap: true,
      isDefault: false,
    })
    expect(calls[2].body).toEqual({
      cheapLLMSettings: { strategy: 'USER_DEFINED', userDefinedProfileId: 'new-id' },
    })
  })

  it.each([
    ['no model', { strategy: 'USER_DEFINED' as const, provider: 'LOCAL' }],
    ['no provider', { strategy: 'USER_DEFINED' as const, model: 'small' }],
    ['the cheapest strategy', { strategy: 'PROVIDER_CHEAPEST' as const, provider: 'LOCAL', model: 'small' }],
  ])('makes no background profile with %s', async (_name, cheapConfig) => {
    await saveStackConfiguration(input({ cheapConfig }))
    expect(made()).toEqual(['POST /api/v1/connection-profiles', 'PUT /api/v1/settings/chat'])
  })

  it('creates the embedding and image profiles as defaults', async () => {
    await saveStackConfiguration(
      input({
        embeddingConfig: { provider: 'LOCAL', model: 'vec', dimensions: 384 },
        imageConfig: { provider: 'ACME', model: 'paint' },
      }),
    )
    expect(bodyOf('POST', '/api/v1/embedding-profiles')).toMatchObject({
      name: 'Local - vec',
      provider: 'LOCAL',
      modelName: 'vec',
      dimensions: 384,
      baseUrl: 'http://localhost:9',
      isDefault: true,
    })
    expect(bodyOf('POST', '/api/v1/image-profiles')).toMatchObject({
      name: 'Acme - paint',
      provider: 'ACME',
      modelName: 'paint',
      apiKeyId: 'key-1',
      isDefault: true,
    })
  })

  it('steps round names already taken, its own new ones included', async () => {
    await saveStackConfiguration(
      input({
        cheapConfig: { strategy: 'USER_DEFINED', provider: 'ACME', model: 'big' },
        embeddingConfig: { provider: 'ACME', model: 'vec' },
        imageConfig: { provider: 'ACME', model: 'paint' },
        takenProfileNames: {
          connection: ['acme - big', 'Cheap - Acme - big'],
          embedding: ['Acme - vec'],
          image: ['Acme - paint'],
        },
      }),
    )
    expect(calls.map((c) => c.body.name)).toEqual([
      'Acme - big (2)',
      'Cheap - Acme - big (2)',
      'Acme - vec (2)',
      'Acme - paint (2)',
      undefined,
    ])
  })

  it('stops at the first refused write, in the server’s words', async () => {
    refuse = '/api/v1/connection-profiles'
    await expect(saveStackConfiguration(input())).rejects.toThrow('Name taken')
    expect(calls).toHaveLength(1)
  })
})

describe('a run over an existing set-up', () => {
  const ref = (id: string, name: string, model: string) => ({ id, name, provider: 'ACME', model, apiKeyId: 'key-1', baseUrl: null })
  const existingProfiles = {
    chat: ref('c-1', 'Acme - big', 'big'),
    cheap: ref('k-1', 'Cheap - Acme - small', 'small'),
    embedding: ref('e-1', 'Acme - vec', 'vec'),
    image: ref('i-1', 'Acme - paint', 'paint'),
  }
  const takenProfileNames = {
    connection: ['Acme - big', 'Cheap - Acme - small'],
    embedding: ['Acme - vec'],
    image: ['Acme - paint'],
  }
  const same = {
    existingProfiles,
    takenProfileNames,
    cheapConfig: { strategy: 'USER_DEFINED' as const, provider: 'ACME', model: 'small' },
    embeddingConfig: { provider: 'ACME', model: 'vec' },
    imageConfig: { provider: 'ACME', model: 'paint' },
  }

  it('writes no profile that did not change', async () => {
    await saveStackConfiguration(input(same))
    expect(made()).toEqual(['PUT /api/v1/settings/chat'])
    expect(calls[0].body).toEqual({ cheapLLMSettings: { strategy: 'USER_DEFINED', userDefinedProfileId: 'k-1' } })
  })

  it('updates the same rows when only the models moved', async () => {
    await saveStackConfiguration(
      input({
        ...same,
        chatConfig: { provider: 'ACME', model: 'big2' },
        cheapConfig: { strategy: 'USER_DEFINED', provider: 'ACME', model: 'small2' },
        embeddingConfig: { provider: 'ACME', model: 'vec2', dimensions: 8 },
        imageConfig: { provider: 'ACME', model: 'paint2' },
      }),
    )
    expect(made()).toEqual([
      'PUT /api/v1/connection-profiles/c-1',
      'PUT /api/v1/connection-profiles/k-1',
      'PUT /api/v1/embedding-profiles/e-1',
      'PUT /api/v1/image-profiles/i-1',
      'PUT /api/v1/settings/chat',
    ])
    expect(calls[0].body).toMatchObject({ name: 'Acme - big2', modelName: 'big2', isDefault: true, apiKeyId: 'key-1' })
    expect(calls[1].body).toMatchObject({ name: 'Cheap - Acme - small2', modelName: 'small2', isCheap: true })
    expect(calls[2].body).toMatchObject({ name: 'Acme - vec2', modelName: 'vec2', dimensions: 8 })
    expect(calls[3].body).toMatchObject({ name: 'Acme - paint2', modelName: 'paint2' })
    expect(calls[4].body).toEqual({ cheapLLMSettings: { strategy: 'USER_DEFINED', userDefinedProfileId: 'k-1' } })
  })

  it('gives a new key to every row of its provider, and nothing else (#809)', async () => {
    await saveStackConfiguration(input({ ...same, apiKeyIds: { ACME: 'key-2' } }))
    expect(made()).toEqual([
      'PUT /api/v1/connection-profiles/c-1',
      'PUT /api/v1/connection-profiles/k-1',
      'PUT /api/v1/embedding-profiles/e-1',
      'PUT /api/v1/image-profiles/i-1',
      'PUT /api/v1/settings/chat',
    ])
    expect(calls[0].body).toEqual({ name: 'Acme - big', modelName: 'big', apiKeyId: 'key-2', isDefault: true })
    // No vector size: a new key must not have everything embedded again.
    expect(calls[2].body).toEqual({ name: 'Acme - vec', modelName: 'vec', apiKeyId: 'key-2', isDefault: true })
  })

  it('writes a new address, and leaves a key and address nobody changed (#809)', async () => {
    const row = { id: 'c-1', name: 'Mine', provider: 'LOCAL', model: 'big', apiKeyId: 'key-own', baseUrl: 'http://old' }
    const local = {
      chatConfig: { provider: 'LOCAL', model: 'big' },
      apiKeyIds: { LOCAL: 'key-other' },
      baseUrls: { LOCAL: 'http://new' },
      existingProfiles: { chat: row },
    }
    await saveStackConfiguration(input({ ...local, unchangedKeys: new Set(['LOCAL']) }))
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/v1/connection-profiles/c-1' })
    expect(calls[0].body).toEqual({ name: 'Mine', modelName: 'big', baseUrl: 'http://new', isDefault: true })

    calls = []
    const untouched = { unchangedKeys: new Set(['LOCAL']), unchangedAddresses: new Set(['LOCAL']) }
    await saveStackConfiguration(input({ ...local, ...untouched }))
    expect(made()).toEqual(['PUT /api/v1/settings/chat'])
  })

  it('gives a stored key to a row that lacks one it needs, and to no other', async () => {
    const chat = { ...ref('c-1', 'Acme - big', 'big'), apiKeyId: null }
    const unchangedKeys = new Set(['ACME'])
    await saveStackConfiguration(input({ existingProfiles: { chat }, unchangedKeys }))
    expect(calls[0].body).toMatchObject({ apiKeyId: 'key-1' })

    calls = []
    await saveStackConfiguration(input({ existingProfiles: { chat }, unchangedKeys, requiresApiKey: () => false }))
    expect(made()).toEqual(['PUT /api/v1/settings/chat'])
  })

  describe('the Built-in embedder, chosen (#809)', () => {
    const embeddingConfig = { provider: 'BUILTIN', model: 'tfidf-bm25-v1' }
    const builtin = { id: 'b-1', name: 'Built-in TF-IDF', provider: 'BUILTIN', model: 'tfidf-bm25-v1' }
    const save = (existing: Partial<typeof existingProfiles> & { builtinEmbedding?: typeof builtin & { isDefault: boolean } }) =>
      saveStackConfiguration(input({ embeddingConfig, existingProfiles: { ...existing } }))

    it('is made the default when another profile is', async () => {
      await save({ embedding: existingProfiles.embedding, builtinEmbedding: { ...builtin, isDefault: false } })
      expect(bodyOf('PUT', '/api/v1/embedding-profiles/b-1')).toEqual({
        name: 'Built-in TF-IDF',
        modelName: 'tfidf-bm25-v1',
        isDefault: true,
      })
    })

    it('is left alone when it is the default already', async () => {
      await save({ builtinEmbedding: { ...builtin, isDefault: true } })
      expect(made()).toEqual(['POST /api/v1/connection-profiles', 'PUT /api/v1/settings/chat'])
    })

    it('is made again, and set to work, when the instance has none', async () => {
      await save({})
      expect(made().slice(1, 3)).toEqual([
        'POST /api/v1/embedding-profiles',
        'POST /api/v1/embedding-profiles/new-id?action=refit',
      ])
      expect(bodyOf('POST', '/api/v1/embedding-profiles')).toMatchObject({ name: 'Built-in TF-IDF', provider: 'BUILTIN', isDefault: true })
    })
  })

  it.each([
    ['created', {}],
    ['updated', { chat: { id: 'c-1', name: 'Cheap - Acme - small', provider: 'RESELLER', model: 'old' } }],
  ])('counts the chat name just %s as taken for the background one', async (_how, existing) => {
    await saveStackConfiguration(
      input({
        providerDisplayName: (id) => (id === 'RESELLER' ? 'Cheap - Acme' : 'Acme'),
        chatConfig: { provider: 'RESELLER', model: 'small' },
        cheapConfig: { strategy: 'USER_DEFINED', provider: 'ACME', model: 'small' },
        existingProfiles: existing,
      }),
    )
    expect(calls[0].body.name).toBe('Cheap - Acme - small')
    expect(calls[1].body.name).toBe('Cheap - Acme - small (2)')
  })
})

describe('existingProfilesFrom', () => {
  const profile = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    name: `name-${id}`,
    provider: 'ACME',
    modelName: `model-${id}`,
    isDefault: false,
    isCheap: false,
    ...over,
  })
  const asRef = (id: string) => ({ id, name: `name-${id}`, provider: 'ACME', model: `model-${id}` })
  const config = (c: unknown[], e: unknown[], i: unknown[]) =>
    existingProfilesFrom({ connectionProfiles: c, embeddingProfiles: e, imageProfiles: i } as never)

  it('takes the default of each kind, and the cheap connection', () => {
    const out = config(
      [profile('a'), profile('b', { isCheap: true }), profile('c', { isDefault: true })],
      [profile('d'), profile('e', { isDefault: true })],
      [profile('f'), profile('g', { isDefault: true })],
    )
    expect(out.existingProfiles).toEqual({ chat: asRef('c'), cheap: asRef('b'), embedding: asRef('e'), image: asRef('g') })
    expect(out.takenProfileNames).toEqual({
      connection: ['name-a', 'name-b', 'name-c'],
      embedding: ['name-d', 'name-e'],
      image: ['name-f', 'name-g'],
    })
  })

  it('finds the Built-in embedder beside another default, and each row’s key and address', () => {
    const { existingProfiles } = config(
      [profile('a', { isDefault: true, apiKeyId: 'k', baseUrl: 'http://x' })],
      [profile('d', { isDefault: true }), profile('e', { provider: 'BUILTIN' })],
      [],
    )
    expect(existingProfiles.chat).toMatchObject({ apiKeyId: 'k', baseUrl: 'http://x' })
    expect(existingProfiles.embedding?.id).toBe('d')
    expect(existingProfiles.builtinEmbedding).toMatchObject({ id: 'e', isDefault: false })
  })

  it('with no default takes no chat profile, but the first embedder and painter', () => {
    const out = config([profile('a')], [profile('d')], [profile('f')])
    expect(out.existingProfiles).toEqual({
      chat: undefined,
      cheap: undefined,
      embedding: asRef('d'),
      image: asRef('f'),
    })
  })
})

describe('profileAddressesAfterSave (#1085)', () => {
  const row = (id: string, baseUrl: string | null, isDefault: boolean) => ({
    id, name: id, provider: 'LOCAL', apiKeyId: null, baseUrl, modelName: 'm', isDefault, dimensions: null,
  })
  const after = (over: Partial<StackSaveInput>) => {
    const config = {
      apiKeys: [],
      connectionProfiles: [],
      embeddingProfiles: [row('d', 'http://old', true), row('e', 'http://spare', false)],
      imageProfiles: [row('f', 'http://easel', true)],
      chatSettings: {},
    }
    return profileAddressesAfterSave(input({ ...existingProfilesFrom(config), ...over }), config).LOCAL
  }
  const local = { provider: 'LOCAL', model: 'm' }

  it('keeps every address when neither part is chosen', () => {
    expect(after({})).toEqual(['http://old', 'http://spare', 'http://easel'])
  })

  it('trades the old address for the new in the row the save moves, and only there', () => {
    expect(after({ embeddingConfig: local })).toEqual(['http://spare', 'http://localhost:9', 'http://easel'])
    expect(after({ imageConfig: local })).toEqual(['http://old', 'http://spare', 'http://localhost:9'])
  })

  it('leaves a row its own address when the wizard’s was not chosen in this run', () => {
    expect(after({ embeddingConfig: local, unchangedAddresses: new Set(['LOCAL']) })).toEqual([
      'http://old', 'http://spare', 'http://easel',
    ])
  })
})
