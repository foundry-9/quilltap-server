/**
 * Importing API keys goes through the key store.
 *
 * The import read the stored keys with the reader that answers an empty list
 * when the read fails, so a failed read stored every key again; it compared
 * providers by exact text, so a key saved under a provider's old name was
 * stored a second time; and it never compared the file's keys with each other.
 * The preview had the first two faults as well.
 *
 * The routes, the plan, the store's lock, the provider comparison and the
 * file's encryption are the real ones. The key table is a list.
 */

jest.mock('@/lib/auth/session')
jest.mock('@/lib/repositories/factory')
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    getPhase: () => 'ready',
    isPepperResolved: () => true,
    getPepperState: () => 'resolved',
    isLockedMode: () => false,
    getStartupStop: () => null,
  },
}))
jest.mock('@/lib/api-keys/auto-associate', () => ({
  autoAssociateApiKeys: jest.fn(async () => ({ associations: [], errors: [] })),
  autoAssociateAllKeys: jest.fn(async () => ({ associations: [], errors: [] })),
}))
jest.mock('@/lib/background-jobs/embedding-key-hold', () => ({
  releaseEmbeddingJobsAwaitingKey: jest.fn(async () => 0),
}))
jest.unmock('@/lib/encryption')

import { autoAssociateApiKeys } from '@/lib/api-keys/auto-associate'
import { getServerSession } from '@/lib/auth/session'
import { releaseEmbeddingJobsAwaitingKey } from '@/lib/background-jobs/embedding-key-hold'
import { encryptWithPassphrase, signWithPassphrase } from '@/lib/encryption'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { ApiKey } from '@/lib/schemas/types'
import { POST } from '@/server/routes/v1/api-keys/route'
import { useFakeRepositories, type FakeRepositories } from '../../../../../helpers/fake-repositories'

const PASSPHRASE = 'an invented passphrase'
const THEN = '2026-11-01T00:00:00.000Z'

type FileKey = { provider?: string; label?: string; apiKey?: string }

let stored: ApiKey[]
let repos: FakeRepositories

const row = (id: string, provider: string, label: string, value: string): ApiKey =>
  ({ id, provider, label, key_value: value, isActive: true, createdAt: THEN, updatedAt: THEN }) as ApiKey
const work = (provider: string, apiKey: string): FileKey => ({ provider, label: 'Work', apiKey })
/** What is stored, as `provider/label/value`. */
const table = () => stored.map((key) => `${key.provider}/${key.label}/${key.key_value}`)

function sealed(keys: FileKey[]) {
  const box = encryptWithPassphrase({ keys }, PASSPHRASE)
  const payload = { ciphertext: box.ciphertext, iv: box.iv, authTag: box.authTag }
  return {
    format: 'quilltap-apikeys',
    version: 1,
    encryption: { salt: box.salt, kdfIterations: box.iterations },
    payload,
    signature: signWithPassphrase(JSON.stringify(payload), PASSPHRASE, box.iterations),
  }
}

async function post(query: string, body: object) {
  const response = await POST(
    new Request(`http://localhost/api/v1/api-keys${query}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
  return { status: response.status, body: await response.json() }
}

const importKeys = (keys: FileKey[], duplicateHandling?: 'skip' | 'replace' | 'rename') =>
  post('?action=import', { file: sealed(keys), passphrase: PASSPHRASE, duplicateHandling })
const preview = (keys: FileKey[]) => post('?action=import-preview', { file: sealed(keys), passphrase: PASSPHRASE })

beforeEach(async () => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)
  await providerRegistry.initialize([
    { metadata: { providerName: 'GOOGLE', displayName: 'Google', legacyNames: ['GOOGLE_IMAGEN'] }, config: {} } as never,
    { metadata: { providerName: 'OPENAI', displayName: 'OpenAI' }, config: {} } as never,
  ])
  stored = []
  const readAll = async () => stored.map((key) => ({ ...key }))
  repos = useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    connections: {
      getApiKeys: readAll,
      getApiKeysOrThrow: readAll,
      createApiKey: async (data) => {
        const key = { ...data, id: `new-${stored.length + 1}`, createdAt: THEN, updatedAt: THEN } as ApiKey
        stored.push(key)
        return { ...key }
      },
      updateApiKey: async (id, data) => {
        const key = stored.find((one) => one.id === id)
        return key ? { ...Object.assign(key, data) } : null
      },
    },
  })
})

afterAll(async () => {
  await providerRegistry.initialize([])
})

describe('the stored keys cannot be read', () => {
  beforeEach(() => {
    stored = [row('k1', 'OPENAI', 'Work', 'sk-one')]
    repos.failReads('connections', 'getApiKeys', 'getApiKeysOrThrow')
  })

  it.each(['skip', 'replace', 'rename'] as const)('an import with %s stores nothing and fails', async (handling) => {
    const answer = await importKeys([work('OPENAI', 'sk-one')], handling)
    expect(table()).toEqual(['OPENAI/Work/sk-one'])
    expect(answer).toMatchObject({ status: 503, body: { code: 'READ_FAILED' } })
  })

  it('a preview fails, and does not say that there are no duplicates', async () => {
    expect(await preview([work('OPENAI', 'sk-one')])).toMatchObject({ status: 503, body: { code: 'READ_FAILED' } })
  })

  it('an export fails, and does not say that there are no keys', async () => {
    expect((await post('?action=export', { passphrase: PASSPHRASE })).status).toBe(500)
  })
})

describe('a key saved under another name of its provider', () => {
  const NAMES = [
    ['an old name in the store', 'GOOGLE_IMAGEN', 'GOOGLE'],
    ['an old name in the file', 'GOOGLE', 'GOOGLE_IMAGEN'],
    ['another case', 'OPENAI', 'openai'],
  ]

  it.each(NAMES)('is a duplicate in the preview: %s', async (_what, inStore, inFile) => {
    stored = [row('k1', inStore, 'Work', 'sk-one')]
    const shown = await preview([work(inFile, 'sk-two')])
    expect(shown.body).toMatchObject({ duplicateCount: 1, keys: [{ isDuplicate: true, existingId: 'k1' }] })
  })

  it.each(NAMES)('is a duplicate in the import: %s', async (_what, inStore, inFile) => {
    stored = [row('k1', inStore, 'Work', 'sk-one')]

    expect((await importKeys([work(inFile, 'sk-two')], 'skip')).body).toMatchObject({ imported: 0, skipped: 1 })
    expect(table()).toEqual([`${inStore}/Work/sk-one`])

    expect((await importKeys([work(inFile, 'sk-two')], 'replace')).body).toMatchObject({ imported: 0, replaced: 1 })
    expect(table()).toEqual([`${inStore}/Work/sk-two`])
  })
})

describe('two keys of the file under one provider and label', () => {
  it('get a name each when they are imported as new', async () => {
    stored = [row('k1', 'OPENAI', 'Work', 'sk-one')]
    await importKeys([work('OPENAI', 'sk-two'), work('OPENAI', 'sk-three')], 'rename')
    expect(table()).toEqual([
      'OPENAI/Work/sk-one',
      'OPENAI/Work (imported)/sk-two',
      'OPENAI/Work (imported 2)/sk-three',
    ])
  })

  it.each(['skip', 'replace', 'rename'] as const)('are stored once when they are the same key (%s)', async (handling) => {
    const twice = [work('OPENAI', 'sk-one'), work('OPENAI', 'sk-one')]
    expect((await importKeys(twice, handling)).body).toMatchObject({ imported: 1, skipped: 1, errors: [] })
    expect(table()).toEqual(['OPENAI/Work/sk-one'])
  })

  it('are one duplicate in the preview when they are the same key', async () => {
    const shown = await preview([work('OPENAI', 'sk-one'), work('OPENAI', 'sk-one')])
    expect(shown.body).toMatchObject({ duplicateCount: 1, keys: [{ isDuplicate: false }, { isDuplicate: true }] })
  })

  it('do not replace each other', async () => {
    stored = [row('k1', 'OPENAI', 'Work', 'sk-old')]
    const answer = await importKeys([work('OPENAI', 'sk-one'), work('OPENAI', 'sk-two')], 'replace')
    expect(answer.body).toMatchObject({ replaced: 1, imported: 1 })
    expect(table()).toEqual(['OPENAI/Work/sk-one', 'OPENAI/Work (imported)/sk-two'])
  })

  it('are both kept, each under its own name, when neither was stored before', async () => {
    const two = [work('OPENAI', 'sk-one'), work('OPENAI', 'sk-two')]
    expect((await preview(two)).body).toMatchObject({ duplicateCount: 0 })
    expect((await importKeys(two)).body).toMatchObject({ imported: 2, skipped: 0 })
    expect(table()).toEqual(['OPENAI/Work/sk-one', 'OPENAI/Work (imported)/sk-two'])
  })

  it('replace two stored keys of that name one for one', async () => {
    stored = [row('k1', 'OPENAI', 'Work', 'sk-one'), row('k2', 'OPENAI', 'Work', 'sk-two')]
    const answer = await importKeys([work('OPENAI', 'sk-one'), work('OPENAI', 'sk-new')], 'replace')
    expect(answer.body).toMatchObject({ replaced: 2, imported: 0 })
    expect(table()).toEqual(['OPENAI/Work/sk-one', 'OPENAI/Work/sk-new'])
  })
})

describe('replacing picks the stored key that the file means', () => {
  /** What is stored under each id, after replacing with the file's keys. */
  const replaceWith = async (keys: FileKey[]) => {
    const { body } = await importKeys(keys, 'replace')
    return { body, values: Object.fromEntries(stored.map((key) => [key.id, key.key_value])) }
  }

  it.each([
    ['an old name', 'GOOGLE_IMAGEN', 'GOOGLE'],
    ['another case', 'openai', 'OPENAI'],
  ])('the one under the same provider name, not an earlier one under %s', async (_what, other, exact) => {
    stored = [row('other', other, 'Work', 'sk-other'), row('exact', exact, 'Work', 'sk-exact')]
    const { values } = await replaceWith([work(exact, 'sk-new')])
    expect(values).toEqual({ other: 'sk-other', exact: 'sk-new' })
  })

  it.each([
    ['other values', 'sk-old', 'sk-older', 'sk-new', 'sk-newer'],
    ['the value that the other one has now', 'sk-b', 'sk-old', 'sk-a', 'sk-b'],
    ['one value for both', 'sk-old', 'sk-older', 'sk-both', 'sk-both'],
  ])('its own row for a key under each name: %s', async (_what, imagenNow, googleNow, imagen, google) => {
    stored = [row('imagen', 'GOOGLE_IMAGEN', 'Work', imagenNow), row('google', 'GOOGLE', 'Work', googleNow)]
    const { body, values } = await replaceWith([work('GOOGLE', google), work('GOOGLE_IMAGEN', imagen)])
    expect(values).toEqual({ imagen, google })
    expect(body).toMatchObject({ replaced: 2, imported: 0, skipped: 0 })
  })

  it('the one that a later key of the file matches better is left for that key', async () => {
    stored = [row('b', 'OPENAI', 'Work', 'sk-b'), row('a', 'OPENAI', 'Work', 'sk-a-new')]
    const { values } = await replaceWith([work('OPENAI', 'sk-a-old'), work('OPENAI', 'sk-b')])
    expect(values).toEqual({ b: 'sk-b', a: 'sk-a-old' })
  })

  it('a later key under the exact name comes before an earlier one under an old name', async () => {
    stored = [row('google', 'GOOGLE', 'Work', 'sk-old')]
    const { values } = await replaceWith([work('GOOGLE_IMAGEN', 'sk-imagen'), work('GOOGLE', 'sk-google')])
    expect(values).toEqual({ google: 'sk-google', 'new-2': 'sk-imagen' })
  })

  it('one key under two names is not stored a second time beside the row it replaced', async () => {
    stored = [row('google', 'GOOGLE', 'Work', 'sk-old')]
    const { body, values } = await replaceWith([work('GOOGLE_IMAGEN', 'sk-one'), work('GOOGLE', 'sk-one')])
    expect(values).toEqual({ google: 'sk-one' })
    expect(body).toMatchObject({ replaced: 1, imported: 0, skipped: 1 })
  })
})

describe('what happens meanwhile', () => {
  it('a store that begins during an import waits for it, and finds its key', async () => {
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let begun = () => {}
    const writing = new Promise<void>((resolve) => { begun = resolve })
    const create = repos.mocks.connections.createApiKey.getMockImplementation()!
    repos.mocks.connections.createApiKey.mockImplementationOnce(async (data) => {
      begun()
      await held
      return create(data)
    })

    const importing = importKeys([work('OPENAI', 'sk-one')])
    await writing
    const storing = post('', { provider: 'OPENAI', label: 'Wizard', apiKey: 'sk-one', reuseMatching: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    await importing

    expect(await storing).toMatchObject({ status: 200, body: { apiKey: { reused: true } } })
    expect(table()).toEqual(['OPENAI/Work/sk-one'])
  })

  it('a key that is deleted before it is replaced is reported, not counted as replaced', async () => {
    stored = [row('k1', 'OPENAI', 'Work', 'sk-old')]
    repos.mocks.connections.updateApiKey.mockResolvedValue(null)
    const answer = await importKeys([work('OPENAI', 'sk-one')], 'replace')
    expect(answer.body).toMatchObject({ replaced: 0, errors: [expect.stringContaining('"Work"')] })
    expect(autoAssociateApiKeys).not.toHaveBeenCalled()
  })
})

describe('the rest of an import', () => {
  it('stores what it can, names what failed, and offers the new keys to profiles', async () => {
    const create = repos.mocks.connections.createApiKey.getMockImplementation()!
    repos.failWrite('connections', 'createApiKey')
    const failing = repos.mocks.connections.createApiKey.getMockImplementation()!
    repos.mocks.connections.createApiKey.mockImplementation((data) => (data.label === 'Broken' ? failing(data) : create(data)))

    const answer = await importKeys([
      { provider: 'OPENAI', label: 'Broken', apiKey: 'sk-secret' },
      { provider: 'OPENAI', label: '', apiKey: 'sk-unnamed' },
      work('OPENAI', 'sk-one'),
    ])

    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ imported: 1, skipped: 0, replaced: 0 })
    expect(answer.body.errors).toEqual([
      expect.stringContaining('"Broken"'),
      'Invalid key data: missing required fields',
    ])
    expect(JSON.stringify(answer.body)).not.toContain('sk-')
    expect(autoAssociateApiKeys).toHaveBeenCalledWith(['new-1'])
    expect(releaseEmbeddingJobsAwaitingKey).toHaveBeenCalledTimes(1)
  })

  it('tries a key that the file holds again when its first write failed', async () => {
    const create = repos.mocks.connections.createApiKey.getMockImplementation()!
    repos.failWrite('connections', 'createApiKey')
    const failing = repos.mocks.connections.createApiKey.getMockImplementation()!
    repos.mocks.connections.createApiKey.mockImplementation(create).mockImplementationOnce(failing)

    const one = work('OPENAI', 'sk-one')
    const answer = await importKeys([one, one, one])
    expect(table()).toEqual(['OPENAI/Work/sk-one'])
    expect(answer.body).toMatchObject({ imported: 1, skipped: 1, errors: [expect.stringContaining('"Work"')] })
  })

  it('of a file with no keys changes nothing', async () => {
    expect((await preview([])).body).toMatchObject({ valid: true, keyCount: 0, duplicateCount: 0 })
    expect((await importKeys([])).body).toMatchObject({ imported: 0, skipped: 0, replaced: 0, errors: [] })
    expect(releaseEmbeddingJobsAwaitingKey).not.toHaveBeenCalled()
  })
})
