/**
 * A write to an archived character is refused with a 409 that says it is
 * archived. The favorite, control and Carina switches, and Rename/Replace,
 * each caught the refusal themselves and answered a general server error.
 *
 * The requests go through the exported route, the real middleware and the real
 * repository's guard; only the rows are made up.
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
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
// ESM-only dependencies; nothing here renders.
jest.mock('@/lib/services/markdown-renderer.service', () => ({}))

import { getServerSession } from '@/lib/auth/session'
import { CharactersRepository } from '@/lib/database/repositories/characters.repository'
import { publishRealtime } from '@/lib/realtime/bus'
import { POST } from '@/server/routes/v1/characters/[id]/route'
import { useFakeRepositories } from '../../../../../../../helpers/fake-repositories'

const ID = '11111111-1111-4111-8111-111111111111'
const THEN = '2026-11-01T00:00:00.000Z'
const ARCHIVED = {
  id: ID, name: 'Peregrine Vole', tags: [], partnerLinks: [], avatarOverrides: [], isFavorite: false, npc: false,
  controlledBy: 'llm', characterDocumentMountPointId: null, archivedAt: THEN, createdAt: THEN, updatedAt: THEN,
}

const updateOne = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: 'user-1' } } as never)

  const real = new CharactersRepository()
  jest.spyOn(real as never as { getCollection: () => unknown }, 'getCollection').mockResolvedValue({
    findOne: async () => ({ ...ARCHIVED }),
    updateOne,
  } as never)
  useFakeRepositories({
    users: { findById: async () => ({ id: 'user-1' }) as never },
    characters: {
      findByIdRaw: async () => ARCHIVED as never,
      findById: async () => ARCHIVED as never,
      update: (id, data) => real.update(id, data),
      setFavorite: (id, on) => real.setFavorite(id, on),
      setControlledBy: (id, by) => real.setControlledBy(id, by),
      setCanBeCarina: (id, on) => real.setCanBeCarina(id, on),
    },
    memories: { findByCharacterId: async () => [] },
    chats: { findByCharacterId: async () => [] },
  })
})

const act = (action: string, body: object = {}) =>
  POST(
    new Request(`http://localhost/api/v1/characters/${ID}?action=${action}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: ID }) },
  )

describe('a write to an archived character says that it is archived', () => {
  it.each([
    ['favorite', {}],
    ['toggle-controlled-by', {}],
    ['toggle-carina', {}],
    ['rename', { primaryRename: { oldValue: 'Peregrine', newValue: 'Percival' }, additionalReplacements: [], dryRun: false }],
  ])('%s is a 409', async (action, body) => {
    const response = await act(action, body)

    expect({ status: response.status, body: await response.json() }).toEqual({
      status: 409,
      body: { error: 'This character is archived; rehydrate it to make changes.' },
    })
    expect(updateOne).not.toHaveBeenCalled()
  })

  it.each(['favorite', 'toggle-controlled-by', 'toggle-carina'])('%s announces nothing', async (action) => {
    await act(action)
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})
