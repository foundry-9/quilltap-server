/**
 * The operator's profile as first-run creates it: the requests sent, what is
 * fatal, and what is only attempted.
 */

import { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile, hasUserCharacter } from '@/lib/ui/first-run/user-profile'

const realFetch = global.fetch
let fetchMock: jest.Mock

/** A body that is a page of HTML, say, though the status is fine. */
const NOT_JSON = Symbol('not JSON')

type Answer = { ok?: boolean; body?: unknown } | Error

function serve(answers: Record<string, Answer>) {
  fetchMock = jest.fn(async (url: string) => {
    const answer = answers[url] ?? { body: {} }
    if (answer instanceof Error) throw answer
    return {
      ok: answer.ok ?? true,
      status: answer.ok === false ? 500 : 200,
      json: async () => {
        if (answer.body === undefined && answer.ok === false) throw new SyntaxError('not json')
        if (answer.body === NOT_JSON) throw new SyntaxError('not json')
        return answer.body
      },
    }
  })
  global.fetch = fetchMock as unknown as typeof fetch
}

afterEach(() => {
  global.fetch = realFetch
})

const CREATE = '/api/v1/characters'
const PROFILE = '/api/v1/user/profile'
const LLM = '/api/v1/characters?controlledBy=llm'
const partner = (id: string) => `/api/v1/characters/${id}?action=set-default-partner`
const resident = ARCHETYPES.find((a) => a.id === DEFAULT_ARCHETYPE_ID)!
const bodyOf = (url: string) => {
  const call = fetchMock.mock.calls.find((c) => c[0] === url)!
  return { method: call[1].method, body: JSON.parse(call[1].body) }
}
const urls = () => fetchMock.mock.calls.map((c) => c[0])

const HAPPY = {
  [CREATE]: { body: { character: { id: 'me' } } },
  [LLM]: { body: { characters: [{ id: 'c1' }, { id: 'c2' }] } },
}

describe('hasUserCharacter', () => {
  const URL_ = '/api/v1/characters?controlledBy=user&limit=1'

  it('answers yes or no from the list', async () => {
    serve({ [URL_]: { body: { characters: [{ id: 'me' }] } } })
    await expect(hasUserCharacter()).resolves.toBe(true)
    serve({ [URL_]: { body: { characters: [] } } })
    await expect(hasUserCharacter()).resolves.toBe(false)
    serve({ [URL_]: { body: {} } })
    await expect(hasUserCharacter()).resolves.toBe(false)
  })

  it('throws when the server will not say', async () => {
    serve({ [URL_]: { ok: false, body: {} } })
    await expect(hasUserCharacter()).rejects.toThrow('Failed to check for an existing profile')
  })
})

describe('createUserProfile', () => {
  it('starts on the Resident', () => {
    expect(resident.label).toBe('The Resident')
  })

  it('creates the character, names the account and partners everyone', async () => {
    serve(HAPPY)
    await createUserProfile('Ada', resident)
    expect(bodyOf(CREATE)).toEqual({
      method: 'POST',
      body: { name: 'Ada', description: resident.description, personality: resident.personality, controlledBy: 'user' },
    })
    expect(bodyOf(PROFILE)).toEqual({ method: 'PUT', body: { name: 'Ada' } })
    for (const id of ['c1', 'c2']) {
      expect(bodyOf(partner(id))).toEqual({ method: 'POST', body: { partnerId: 'me' } })
    }
  })

  it('stops with the server’s sentence when the character is refused', async () => {
    serve({ [CREATE]: { ok: false, body: { error: 'That name is taken' } } })
    await expect(createUserProfile('Ada', resident)).rejects.toThrow('That name is taken')
    expect(urls()).toEqual([CREATE])
  })

  it('has its own words when the refusal has none', async () => {
    serve({ [CREATE]: { ok: false } })
    await expect(createUserProfile('Ada', resident)).rejects.toThrow('Failed to create your profile.')
  })

  it('carries on when the display name cannot be saved', async () => {
    serve({ ...HAPPY, [PROFILE]: new Error('down') })
    await expect(createUserProfile('Ada', resident)).resolves.toBeUndefined()
    expect(urls()).toContain(partner('c1'))
  })

  it.each([
    ['unreachable', new Error('down')],
    ['refused', { ok: false, body: { characters: [{ id: 'c1' }] } }],
    ['empty', { body: {} }],
    ['not JSON', { body: NOT_JSON }],
  ])('partners nobody when the character list is %s', async (_how, answer) => {
    serve({ ...HAPPY, [LLM]: answer as Answer })
    await expect(createUserProfile('Ada', resident)).resolves.toBeUndefined()
    expect(urls()).toEqual([CREATE, PROFILE, LLM])
  })

  it('carries on past one partner link that fails', async () => {
    serve({ ...HAPPY, [partner('c1')]: new Error('down') })
    await expect(createUserProfile('Ada', resident)).resolves.toBeUndefined()
    expect(urls()).toContain(partner('c2'))
  })
})
