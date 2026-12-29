/**
 * Readers that decide something by a preference name it (refactor 5.1,
 * S1.P15). Each case stores a preference with one bad field beside the
 * operator's real choice: the default would decide the other way. The settings
 * are read from a real table; the repositories are fakes.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeManualAnnouncement: jest.fn(async () => null),
  postConciergeDangerAnnouncement: jest.fn(async () => null),
}))
jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueAutonomousRoomTurn: jest.fn(async () => 'job-1'),
}))

import { runScheduledDangerScan } from '@/lib/background-jobs/scheduled-danger-scan'
import { handleAutonomousRoomScheduleTick } from '@/lib/background-jobs/handlers/autonomous-room-schedule-tick'
import { loadChatLadderContext } from '@/lib/settings/chat-ladder-context'
import { readCurrentConciergeOnDuty } from '@/lib/services/dangerous-content/current-state'
import { maybeAutoSwitchAfterRefusal } from '@/lib/services/dangerous-content/refusal-ledger'
import { startAutonomousRoomManually, updateAutonomousRoomSettings } from '@/lib/services/chat-message/autonomous-room.service'
import { resolveChatExtractionProfileId } from '@/lib/memory/extraction/context'
import { resolveWardrobeImageProfile } from '@/lib/image-gen/profile-resolution'
import { resolveVisionProfile } from '@/lib/llm/vision-request'
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback'
import { handleAnalyzeImage, handleAnalyzeImageProfiles } from '@/lib/wardrobe/routes/analyze-image'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const CHAT = '11111111-1111-4111-8111-111111111111'
const damaged = (key: string) => ({ name: 'InvalidSettingError', id: key })

let table: InstanceSettingsTable
let repos: FakeRepositories
let chat: Record<string, unknown>

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
  chat = { id: CHAT, chatType: 'salon', participants: [], messageCount: 9, conciergeMode: null }
  repos = useFakeRepositories({
    chats: {
      findById: async () => ({ ...chat }) as never,
      findAll: async () => [{ ...chat }] as never,
      getModerationRefusalLedger: async () => ({ count: 9 }) as never,
      update: async (_id, patch) => (chat = { ...chat, ...patch }) as never,
      setConciergeMode: async (_id, columns) => { chat = { ...chat, ...columns }; return true },
    },
  })
})
afterEach(() => table.close())

describe('a Concierge who was sent off duty, in a setting with one bad field', () => {
  beforeEach(() => table.store('conciergeSettings', { enabled: false, autoSwitchAfterRefusals: 'two' }))

  it('does not move a chat to the uncensored desk after refusals', async () => {
    await maybeAutoSwitchAfterRefusal(CHAT)
    expect(chat.conciergeMode).toBeNull()
  })

  it('is not taken for on duty when a refusal comes: the choice the turn began with stands', async () => {
    await expect(readCurrentConciergeOnDuty('user-1', false)).resolves.toBe(false)
  })

  it('makes the scan of the chats fail, and not finish as if there were nothing to do', async () => {
    await expect(runScheduledDangerScan()).rejects.toMatchObject(damaged('conciergeSettings'))
  })
})

it('keeps the choice the turn began with when the settings cannot be read at the refusal', async () => {
  table.store('conciergeSettings', { enabled: false })
  table.failNextReads(1)
  await expect(readCurrentConciergeOnDuty('user-1', false)).resolves.toBe(false)
})

describe('a ceiling on the destructive tools of autonomous rooms, in a setting with one bad field', () => {
  beforeEach(() => {
    chat.chatType = 'autonomous'
    table.store('autonomousRoomSettings', { destructiveToolPolicy: 'always_refuse', dailyTokenBudget: 'lots' })
  })

  it('is not lifted: allowing them in a room is refused, and nothing is saved', async () => {
    await expect(updateAutonomousRoomSettings(CHAT, { runDestructiveToolsAllowed: true })).rejects.toMatchObject(damaged('autonomousRoomSettings'))
    expect(chat).not.toHaveProperty('runDestructiveToolsAllowed')
  })

  it('does not stop another change to a room that is not to have them', async () => {
    await expect(updateAutonomousRoomSettings(CHAT, { title: 'The Orchid House', runDestructiveToolsAllowed: false })).resolves.toMatchObject({ ok: true })
    expect(chat).toMatchObject({ title: 'The Orchid House', runDestructiveToolsAllowed: 0 })
  })

  it('does not stop another change to a room that has them already, and leaves that as it was', async () => {
    chat.runDestructiveToolsAllowed = 1
    await expect(updateAutonomousRoomSettings(CHAT, { title: 'The Orchid House', runDestructiveToolsAllowed: true })).resolves.toMatchObject({ ok: true })
    expect(chat).toMatchObject({ title: 'The Orchid House', runDestructiveToolsAllowed: 1 })
  })

  it('stops a start by hand before the room is changed', async () => {
    await expect(startAutonomousRoomManually(CHAT, 'user-1')).rejects.toMatchObject(damaged('autonomousRoomSettings'))
    expect(chat).not.toHaveProperty('runState')
  })

  it('passes over no scheduled run for good', async () => {
    const slot = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    Object.assign(chat, { scheduleCron: '0 4 * * *', scheduleNextRunAt: slot, runState: 'idle' })
    await expect(handleAutonomousRoomScheduleTick({ id: 'tick' } as never)).rejects.toMatchObject(damaged('autonomousRoomSettings'))
    expect(chat.scheduleNextRunAt).toBe(slot)
  })
})

it('names no profile to read a chat on when the background model in the settings is damaged', async () => {
  repos.mocks.connections.findById.mockResolvedValue({ id: 'local' } as never)
  table.store('cheapLLMSettings', { strategy: 'USER_DEFINED', defaultCheapProfileId: 7 })
  await expect(resolveChatExtractionProfileId({ participants: [] })).rejects.toMatchObject(damaged('cheapLLMSettings'))
})

it('does not answer the settings a chat inherits from defaults when they cannot be read', async () => {
  table.failNextReads(1)
  await expect(loadChatLadderContext({ repos: repos.container, chat: null })).rejects.toMatchObject({ code: 'READ_FAILED' })
})

describe('a profile chosen to draw the garments, in a setting with one bad field', () => {
  const imageProfiles = () => repos.mocks.imageProfiles
  beforeEach(() => {
    table.store('wardrobeImageSettings', { imageProfileId: CHAT, generateFromTools: 'yes' })
    imageProfiles().findById.mockImplementation((async (id: string) => ({ id, apiKeyId: 'key' })) as never)
    imageProfiles().findDefault.mockResolvedValue({ id: 'elsewhere', apiKeyId: 'key' } as never)
  })

  it('is not passed over for the default one', async () => {
    await expect(resolveWardrobeImageProfile(repos.container)).rejects.toMatchObject(damaged('wardrobeImageSettings'))
    expect(imageProfiles().findDefault).not.toHaveBeenCalled()
  })

  it('does not stop a picture on a profile picked for it', async () => {
    await expect(resolveWardrobeImageProfile(repos.container, 'picked')).resolves.toMatchObject({ id: 'picked' })
  })
})

describe('a damaged choice of the profile that describes pictures', () => {
  const seesPictures = { id: 'cloud', name: 'Cloud', provider: 'OPENAI', modelName: 'gpt-4o', isCheap: true, supportsImageUpload: true }
  const context = () => ({ repos: repos.container, user: { id: 'user-1' } }) as never
  beforeEach(() => {
    table.storeText('imageDescriptionProfileId', '"local-one')
    repos.mocks.connections.findAll.mockResolvedValue([seesPictures] as never)
  })

  it('is not passed over for any profile that can see', async () => {
    await expect(resolveVisionProfile(repos.container, { prefer: 'cheap', configured: 'honour' })).rejects.toMatchObject(damaged('imageDescriptionProfileId'))
    expect(repos.mocks.connections.findAll).not.toHaveBeenCalled()
  })

  it('leaves the picture without a description, and says which card to open; the turn or the upload goes on', async () => {
    const picture = { id: 'f1', filepath: '/f1', filename: 'kettle.webp', mimeType: 'image/webp', size: 3, data: 'AAAA' }
    const result = await generateImageDescription(picture, repos.container, 'user-1', { freshLook: true })
    expect(result).toMatchObject({ type: 'unsupported', error: expect.stringContaining('Image Description card') })
    expect(repos.mocks.connections.findAll).not.toHaveBeenCalled()
  })

  it('still lists the profiles for a wardrobe picture, names none as usual, and refuses to choose one', async () => {
    const listed = await handleAnalyzeImageProfiles(new Request('http://localhost/'), context())
    expect((await listed.json()).defaultProfileId).toBeNull()
    const body = JSON.stringify({ image: 'AAAA', mimeType: 'image/png' })
    const refused = await handleAnalyzeImage(new Request('http://localhost/', { method: 'POST', body }), context())
    expect(refused.status).toBe(409)
    expect((await refused.json()).error).toContain('Image Description card')
  })
})
