/**
 * Reclassify: the profile the check runs on is found before the last verdict
 * is cleared, so a refusal or a failed read leaves the chat as it was.
 */

jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueChatDangerClassification: jest.fn() }))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}))

import { enqueueChatDangerClassification } from '@/lib/background-jobs/queue-service'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import { InvalidSettingError } from '@/lib/instance-settings/errors'
import { handleReclassifyDanger } from '@/server/routes/v1/chats/[id]/actions/danger-classification'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: 'small', parameters: {}, ...over })
const seat = (connectionProfileId: string) => ({ id: connectionProfileId, type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId })

let fake: FakeRepositories
const reclassify = (...participants: object[]) =>
  handleReclassifyDanger('chat-1', { id: 'chat-1', participants } as never, { repos: fake.container } as never)

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
  jest.mocked(enqueueChatDangerClassification).mockResolvedValue({ jobId: 'job-1', isNew: true })
  fake = useFakeRepositories({
    chats: { update: async () => ({ id: 'chat-1' }) as never },
    connections: { findAllOrThrow: async () => [profile('first'), profile('second'), profile('default', { isDefault: true })] as never },
  })
})

it.each([
  ['the next seat’s when a profile is gone', [seat('gone'), seat('second')], 'second'],
  ['the default one when no seat has any', [], 'default'],
])('clears the verdict and queues the check on %s', async (_what, seats, expected) => {
  expect((await reclassify(...seats)).status).toBe(200)
  expect(fake.mocks.chats.update).toHaveBeenCalledWith('chat-1', expect.objectContaining({ isDangerousChat: null }))
  expect(enqueueChatDangerClassification).toHaveBeenCalledWith({ chatId: 'chat-1', connectionProfileId: expected })
})

it.each([
  ['there is no profile', 400, () => fake.mocks.connections.findAllOrThrow.mockResolvedValue([])],
  ['the profiles cannot be read', 500, () => fake.failReads('connections', 'findAllOrThrow')],
  ['a setting that chooses the model is damaged', 500, () => jest.mocked(getInstanceSettings).mockRejectedValue(new InvalidSettingError('cheapLLMSettings', 40, ['strategy']))],
])('clears nothing when %s', async (_what, status, breakIt) => {
  breakIt()
  expect((await reclassify(seat('first'))).status).toBe(status)
  expect(fake.mocks.chats.update).not.toHaveBeenCalled()
  expect(enqueueChatDangerClassification).not.toHaveBeenCalled()
})
