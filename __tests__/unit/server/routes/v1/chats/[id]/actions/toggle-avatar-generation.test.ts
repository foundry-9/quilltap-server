/**
 * POST /api/v1/chats/[id]?action=toggle-avatar-generation, through the route's
 * own dispatch: whom the switch has drawn, and what it does with a wanted value.
 */

import { useFakeRepositories, type FakeRepositories } from '../../../../../../../helpers/fake-repositories'

jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueCharacterAvatarGeneration: jest.fn(),
}))
// ESM-only dependencies; nothing here renders.
jest.mock('@/lib/services/markdown-renderer.service', () => ({}))

import { enqueueCharacterAvatarGeneration } from '@/lib/background-jobs/queue-service'
import { handlePost } from '@/server/routes/v1/chats/[id]/handlers/post'

const CHAT = '11111111-1111-4111-8111-111111111111'
const enqueue = jest.mocked(enqueueCharacterAvatarGeneration)

let repos: FakeRepositories
let row: Record<string, unknown>

const seat = (name: string, over: Record<string, unknown> = {}) =>
  ({ id: `seat-${name}`, type: 'CHARACTER', characterId: name, controlledBy: 'llm', status: 'active', ...over })

const press = (body?: string) =>
  handlePost(
    new Request(`http://localhost:3000/api/v1/chats/${CHAT}?action=toggle-avatar-generation`, { method: 'POST', body }),
    { user: { id: 'user-1' }, repos: repos.container } as never,
    CHAT,
  )

const drawn = () => enqueue.mock.calls.map(([job]) => job.characterId)

beforeEach(() => {
  jest.clearAllMocks()
  enqueue.mockResolvedValue({ jobId: 'job-1', isNew: true })
  row = { id: CHAT, avatarGenerationEnabled: false, imageProfileId: 'easel', participants: [seat('Ida')] }
  repos = useFakeRepositories({
    chats: {
      findById: async () => row as never,
      update: async (_id, patch) => (row = { ...row, ...patch }) as never,
    },
    imageProfiles: {
      findById: async (id) => ({ id, apiKeyId: 'key-1' }) as never,
      findDefault: async () => null,
    },
  })
})

describe('whom the switch has drawn', () => {
  it('draws the characters the model plays, and nobody else', async () => {
    row.participants = [seat('Ida'), seat('Mine', { controlledBy: 'user' }), seat('Hush', { status: 'silent' })]

    const response = await press()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ avatarGenerationEnabled: true })
    expect(row.avatarGenerationEnabled).toBe(true)
    expect(drawn()).toEqual(['Ida', 'Hush'])
    expect(enqueue).toHaveBeenCalledWith({ chatId: CHAT, characterId: 'Ida', imageProfileId: 'easel' })
  })

  it.each(['removed', 'absent'])('draws nobody whose seat is %s', async (status) => {
    row.participants = [seat('Ida'), seat('Gone', { status })]
    await press()
    expect(drawn()).toEqual(['Ida'])
  })

  it('goes on to the next character when one cannot be queued', async () => {
    row.participants = [seat('Ida'), seat('Bram')]
    enqueue.mockRejectedValueOnce(new Error('the queue is shut'))
    expect((await press()).status).toBe(200)
    expect(drawn()).toEqual(['Ida', 'Bram'])
  })

  it('draws nobody when it is switched off', async () => {
    row.avatarGenerationEnabled = true
    expect(await (await press()).json()).toEqual({ avatarGenerationEnabled: false })
    expect(drawn()).toEqual([])
  })

  it('still switches on when there is no usable image profile', async () => {
    row.imageProfileId = null
    expect(await (await press()).json()).toEqual({ avatarGenerationEnabled: true })
    expect(drawn()).toEqual([])
  })
})

describe('a wanted value', () => {
  it.each([true, false])('is what the switch is afterwards, however often it is asked for (%s)', async (enabled) => {
    row.avatarGenerationEnabled = !enabled
    for (let i = 0; i < 2; i++) {
      expect(await (await press(JSON.stringify({ enabled }))).json()).toEqual({ avatarGenerationEnabled: enabled })
    }
    expect(row.avatarGenerationEnabled).toBe(enabled)
    // The second request changed nothing, so it wrote nothing and drew nobody again.
    expect(repos.mocks.chats.update).toHaveBeenCalledTimes(1)
    expect(drawn()).toEqual(enabled ? ['Ida'] : [])
  })

  it('turns the switch over when none is named', async () => {
    await press('{}')
    expect(row.avatarGenerationEnabled).toBe(true)
    await press()
    expect(row.avatarGenerationEnabled).toBe(false)
  })

  it('is refused when it is misspelled, and nothing changes', async () => {
    await expect(press(JSON.stringify({ enable: false }))).rejects.toThrow()
    expect(repos.mocks.chats.update).not.toHaveBeenCalled()
  })
})
