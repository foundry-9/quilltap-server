/**
 * PUT /api/v1/chats/[id]: a refused update has saved nothing. Every check
 * comes before the first write, and the row is written once.
 */

import { useFakeRepositories, type FakeRepositories } from '../../../../../../../helpers/fake-repositories'

const mockFlip = jest.fn()
jest.mock('@/lib/services/dangerous-content/manual-flip', () => ({
  applyConciergeFlip: (...args: unknown[]) => mockFlip(...args),
}))
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostStatusChangeAnnouncement: jest.fn(),
  postHostRemoveAnnouncement: jest.fn(),
  postHostSilentModeAnnouncement: jest.fn(),
}))
jest.mock('@/lib/services/chat-enrichment.service', () => ({
  enrichParticipantDetail: jest.fn(async (p: unknown) => p),
}))

jest.mock('@/server/routes/v1/chats/[id]/actions', () => ({ handleSetState: jest.fn() }))

import { handlePut } from '@/server/routes/v1/chats/[id]/handlers/put'

const CHAT = '11111111-1111-4111-8111-111111111111'
const TEMPLATE = '22222222-2222-4222-8222-222222222222'
const PROFILE = '33333333-3333-4333-8333-333333333333'
const PROJECT = '44444444-4444-4444-8444-444444444444'
const SEAT_A = '55555555-5555-4555-8555-555555555555'
const SEAT_B = '66666666-6666-4666-8666-666666666666'
const UNKNOWN = '99999999-9999-4999-8999-999999999999'

const seat = (id: string, status = 'active') => ({ id, type: 'CHARACTER', characterId: `char-${id}`, status })

let repos: FakeRepositories
let row: Record<string, unknown>

const put = (body: unknown) =>
  handlePut(
    new Request(`http://localhost:3000/api/v1/chats/${CHAT}`, { method: 'PUT', body: JSON.stringify(body) }),
    { user: { id: 'user-1' }, repos: repos.container } as never,
    CHAT,
  )

const expectNothingWritten = () => {
  expect(repos.mocks.chats.update).not.toHaveBeenCalled()
  expect(repos.mocks.chats.setTurnMode).not.toHaveBeenCalled()
  expect(repos.mocks.chats.removeParticipant).not.toHaveBeenCalled()
  expect(mockFlip).not.toHaveBeenCalled()
}

beforeEach(() => {
  jest.clearAllMocks()
  mockFlip.mockResolvedValue({ changed: false })
  row = { id: CHAT, title: 'Low tide', turnMode: null, participants: [seat(SEAT_A), seat(SEAT_B)] }
  const known = (id: string, stored: string) => (id === stored ? { id } : null) as never
  repos = useFakeRepositories({
    chats: {
      findById: async () => row as never,
      update: async (_id, patch) => (row = { ...row, ...patch }) as never,
      setTurnMode: async () => true,
      // The door's own two refusals, as it makes them.
      removeParticipant: async (_id, seatId) => {
        const seats = row.participants as Array<{ id: string; status: string }>
        if (!seats.some((p) => p.id === seatId)) return null
        if (!seats.some((p) => p.id !== seatId && p.status === 'active')) {
          throw new Error('Cannot remove the last participant from a chat')
        }
        return row as never
      },
    },
    roleplayTemplates: { findById: async (id) => known(id, TEMPLATE) },
    imageProfiles: { findById: async (id) => known(id, PROFILE) },
    projects: { findById: async (id) => known(id, PROJECT) },
    characters: { findById: async () => null },
  })
})

describe('a refused update writes nothing', () => {
  it.each([
    ['a good template and an unknown image profile', { roleplayTemplateId: TEMPLATE, imageProfileId: UNKNOWN }, 404, 'Image profile not found'],
    ['a good template and an unknown project', { roleplayTemplateId: TEMPLATE, chat: { projectId: UNKNOWN } }, 404, 'Project not found'],
    ['a good image profile and an unknown template under chat', { imageProfileId: PROFILE, chat: { roleplayTemplateId: UNKNOWN } }, 404, 'Roleplay template not found'],
    ['an unknown image profile under chat', { chat: { title: 'High tide', imageProfileId: UNKNOWN } }, 404, 'Image profile not found'],
    ['a title and a seat that is not in the chat', { chat: { title: 'High tide' }, removeParticipantId: UNKNOWN }, 404, 'Participant not found'],
  ])('%s', async (_label, body, status, sentence) => {
    const res = await put(body)
    expect(res.status).toBe(status)
    expect((await res.json()).error).toBe(sentence)
    expectNothingWritten()
  })

  it('a title, a turn mode and the removal of the last seat present', async () => {
    row.participants = [seat(SEAT_A), seat(SEAT_B, 'removed')]
    const res = await put({ chat: { title: 'High tide' }, turnMode: 'turns', conciergeState: 'locked', removeParticipantId: SEAT_A })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('Cannot remove the last participant from a chat')
    expectNothingWritten()
  })
})

describe('an accepted update', () => {
  it('is one write of the row, with the values under chat over the shortcuts', async () => {
    const res = await put({ roleplayTemplateId: null, imageProfileId: PROFILE, chat: { title: 'High tide', roleplayTemplateId: TEMPLATE } })
    expect(res.status).toBe(200)
    expect(repos.mocks.chats.update.mock.calls).toEqual([
      [CHAT, { imageProfileId: PROFILE, roleplayTemplateId: TEMPLATE, title: 'High tide', isManuallyRenamed: true }],
    ])
  })

  it('clears with null', async () => {
    await put({ roleplayTemplateId: null, imageProfileId: null, chat: { projectId: null } })
    expect(repos.mocks.chats.update.mock.calls).toEqual([
      [CHAT, { roleplayTemplateId: null, imageProfileId: null, projectId: null }],
    ])
  })

  it('leaves the row alone when no field of it was sent', async () => {
    const res = await put({ removeParticipantId: SEAT_A })
    expect(res.status).toBe(200)
    expect(repos.mocks.chats.update).not.toHaveBeenCalled()
    expect(repos.mocks.chats.removeParticipant).toHaveBeenCalledWith(CHAT, SEAT_A)
  })
})
