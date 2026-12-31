/**
 * `generate_image` in an autonomous turn's job child reads no `chats` row
 * after it has written one (#697).
 *
 * In the job child the call's writes are buffered, so a `chats` read after a
 * buffered `chats` write sees the pre-job snapshot and trips the proxy's
 * "Read after buffered write on same table" warning. A call that paints two
 * pictures used to: the second picture's tag inheritance, requester name and
 * image-alert read all followed the first picture's Lantern notice. Now the
 * handler reads everything filing needs once, before it writes, and hands the
 * alert to the writer (`alertEnabled`), as #693 does for the job handlers.
 *
 * The tool runs through the real child repositories proxy, the real Lantern
 * writer and the real tag inheritance. Every name and id here is invented.
 */

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({ getImageProviderConstraints: jest.fn(() => null) }))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))
jest.mock('@/lib/llm/cheap-llm-user-selection', () => ({
  resolveCheapLLMSelectionForUser: jest.fn(),
  selectCheapLLMFromProfiles: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({ classifyContent: jest.fn() }))
jest.mock('@/lib/image-gen/params-builder', () => ({
  buildImageGenParams: jest.fn(),
  resolveProfileLoras: jest.fn(),
}))
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  equippedWardrobeItemsForAppearance: jest.fn(),
  resolveCharacterAppearances: jest.fn(),
  sanitizeAppearancesIfNeeded: jest.fn(),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(),
  resolveDepictionGuidelines: jest.fn(),
  getProjectOfficialMountPointId: jest.fn(),
}))
jest.mock('@/lib/mount-index/tiered-mount-pool', () => ({ resolveProjectMountPointIdsForChat: jest.fn() }))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  craftImagePrompt: jest.fn(),
  extractRoomConversation: jest.fn(),
}))
jest.mock('@/lib/file-storage/lantern-store-bridge', () => ({
  getLanternBackgroundsStore: jest.fn(),
  guardLanternStore: async () => undefined,
  writeLanternBackgroundToMountStore: jest.fn(),
}))
jest.mock('@/lib/files/webp-conversion', () => ({ convertToWebP: jest.fn() }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn() }))
jest.mock('@/lib/services/concierge-notifications/writer', () => ({ postConciergeRefusalAnnouncement: jest.fn() }))
jest.mock('@/lib/atlas/image-reference', () => ({
  ...jest.requireActual('@/lib/atlas/image-reference'),
  loadImageAtlasView: jest.fn(),
}))
jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  nameOfSeatNow: jest.fn(),
}))

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories'
import { getRepositories as mockedFactoryRepositories } from '@/lib/repositories/factory'
import { logger } from '@/lib/logger'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { nameOfSeatNow } from '@/lib/chat/speaker-names'
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy'
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler'

const USER = 'user-1'
const CHAT_ID = '22222222-2222-4222-8222-222222222222'
const PROJECT_ID = '33333333-3333-4333-8333-333333333333'
const SEAT = 'seat-odile'
const PAINTER = {
  id: '11111111-1111-4111-8111-111111111111', userId: USER, name: 'House Painter',
  provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image', apiKeyId: 'key-house',
  isDangerousCompatible: false, parameters: {},
}
const CHEAP = { selection: { provider: 'OPENAI', modelName: 'cheap', connectionProfileId: 'cheap-1', isLocal: false } }

const warn = logger.warn as jest.Mock

function readAfterWriteWarnings(): Array<Record<string, unknown>> {
  return warn.mock.calls
    .filter(([message]) => typeof message === 'string' && message.includes('read-your-writes'))
    .map(([, context]) => context as Record<string, unknown>)
}

function realRepos(alertOn: boolean) {
  return {
    imageProfiles: { findById: jest.fn(async () => PAINTER), findAll: jest.fn(async () => [PAINTER]) },
    connections: {
      findById: jest.fn(async () => null),
      findApiKeyById: jest.fn(async (id: string) => ({ id, key_value: `sk-${id}` })),
      findAll: jest.fn(async () => [{ id: 'cheap-1', provider: 'OPENAI', modelName: 'cheap' }]),
    },
    embeddingProfiles: { findById: jest.fn(async () => null) },
    chats: {
      findById: jest.fn(async (id: string) => (id === CHAT_ID
        ? {
            id: CHAT_ID,
            projectId: PROJECT_ID,
            tags: ['tag-harbour'],
            alertCharactersOfLanternImages: alertOn,
            participants: [{ id: SEAT, type: 'CHARACTER', characterId: 'char-odile', controlledBy: 'llm', status: 'active' }],
          }
        : null)),
      getMessages: jest.fn(async () => []),
      addMessage: jest.fn(),
      addCallUsage: jest.fn(),
    },
    projects: { findById: jest.fn(async () => ({ id: PROJECT_ID, defaultAlertCharactersOfLanternImages: null })) },
    characters: {
      findById: jest.fn(async (id: string) => (id === 'char-odile' ? { id, name: 'Odile' } : null)),
      findAll: jest.fn(async () => []),
    },
    docMountLinkMeta: { addSubject: jest.fn() },
    llmLogs: { create: jest.fn() },
  }
}

function install(repos: ReturnType<typeof realRepos>) {
  jest.mocked(mockedRealRepositories).mockReturnValue(repos as never)
  jest.mocked(mockedFactoryRepositories).mockImplementation(() => getChildRepositoriesProxy())
}

async function runGenerateImageInChild(jobId: string) {
  return runWithJobScope(jobId, async () => {
    const result = await executeImageGenerationTool(
      { prompt: 'two lanterns on a jetty at night' },
      { userId: USER, profileId: PAINTER.id, chatId: CHAT_ID, callingParticipantId: SEAT },
    )
    return { result, writes: flushPendingWrites() }
  }, 'AUTONOMOUS_ROOM_TURN')
}

beforeEach(() => {
  jest.clearAllMocks()
  __resetProxyCacheForTesting()
  process.env.QUILLTAP_JOB_CHILD = '1'

  jest.mocked(createImageProvider).mockImplementation((() => ({
    generateImage: jest.fn(async () => ({
      images: [
        { b64Json: Buffer.from('png-a').toString('base64'), mimeType: 'image/png' },
        { b64Json: Buffer.from('png-b').toString('base64'), mimeType: 'image/png' },
      ],
    })),
  })) as never)
  const cheapSelection = jest.requireMock('@/lib/llm/cheap-llm-user-selection')
  cheapSelection.resolveCheapLLMSelectionForUser.mockResolvedValue(CHEAP)
  cheapSelection.selectCheapLLMFromProfiles.mockReturnValue(CHEAP)
  jest.requireMock('@/lib/services/dangerous-content/gatekeeper.service').classifyContent
    .mockResolvedValue({ verdict: 'clear', score: 0, categories: [], source: 'llm' })
  const params = jest.requireMock('@/lib/image-gen/params-builder')
  params.buildImageGenParams.mockImplementation(({ prompt }: { prompt: string }) => ({ params: { prompt, n: 2 } }))
  params.resolveProfileLoras.mockReturnValue({ triggerPhrase: null })
  const appearance = jest.requireMock('@/lib/image-gen/appearance-resolution')
  appearance.equippedWardrobeItemsForAppearance.mockResolvedValue(undefined)
  appearance.resolveCharacterAppearances.mockResolvedValue({ appearances: [], llmResolved: false })
  appearance.sanitizeAppearancesIfNeeded.mockImplementation(async (a: unknown) => a)
  const aesthetic = jest.requireMock('@/lib/image-gen/aesthetic')
  aesthetic.resolveAesthetic.mockResolvedValue(null)
  aesthetic.resolveDepictionGuidelines.mockResolvedValue([])
  aesthetic.getProjectOfficialMountPointId.mockResolvedValue(null)
  jest.requireMock('@/lib/mount-index/tiered-mount-pool').resolveProjectMountPointIdsForChat.mockResolvedValue({ mountPointIds: [], unread: [] })
  const tasks = jest.requireMock('@/lib/memory/cheap-llm-tasks')
  tasks.craftImagePrompt.mockResolvedValue({ success: false, error: 'down' })
  tasks.extractRoomConversation.mockReturnValue([])
  const bridge = jest.requireMock('@/lib/file-storage/lantern-store-bridge')
  bridge.getLanternBackgroundsStore.mockResolvedValue({ mountPointId: 'lantern' })
  let written = 0
  bridge.writeLanternBackgroundToMountStore.mockImplementation(async () => {
    written += 1
    const n = written
    // The second picture lands after the first one's notice is written, as
    // a slower store write would.
    if (n > 1) await new Promise((resolve) => setTimeout(resolve, 5))
    return { storageKey: `mount-blob:lantern:b${n}`, storedMimeType: 'image/webp', sizeBytes: 4, linkId: `link-${n}` }
  })
  jest.requireMock('@/lib/files/webp-conversion').convertToWebP.mockResolvedValue({
    buffer: Buffer.from('webp'), mimeType: 'image/webp', filename: 'generated.webp', width: 512, height: 512,
  })
  jest.requireMock('@/lib/services/llm-logging.service').logLLMCall.mockResolvedValue(undefined)
  jest.requireMock('@/lib/services/concierge-notifications/writer').postConciergeRefusalAnnouncement.mockResolvedValue(null)
  jest.requireMock('@/lib/atlas/image-reference').loadImageAtlasView.mockResolvedValue({ entries: [], shadowedCount: 0 })
  jest.mocked(nameOfSeatNow).mockResolvedValue('Odile')
})

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD
})

describe('generate_image in the job child (#697)', () => {
  it('paints two pictures, posts both notices, and reads no chats row after writing one', async () => {
    const repos = realRepos(true)
    install(repos)

    const { result, writes } = await runGenerateImageInChild('job-turn-two-pictures')

    expect(result.success).toBe(true)
    expect(result.images).toHaveLength(2)
    const notices = writes.filter((w) => w.method === 'chats.addMessage')
    expect(notices).toHaveLength(2)
    for (const notice of notices) {
      const message = notice.args[1] as { content: string; systemSender: string; attachments: string[] }
      expect(message.systemSender).toBe('lantern')
      expect(message.content).toContain('Odile')
    }
    expect(notices.map((n) => (n.args[1] as { attachments: string[] }).attachments[0]).sort()).toEqual(['link-1', 'link-2'])
    // Both notices answer to the alert read once before the first write.
    expect(repos.projects.findById).toHaveBeenCalledTimes(1)
    expect(readAfterWriteWarnings()).toEqual([])
  })

  it('with the image alert off, posts no notice and still reads nothing after a write', async () => {
    const repos = realRepos(false)
    install(repos)

    const { result, writes } = await runGenerateImageInChild('job-turn-alert-off')

    expect(result.success).toBe(true)
    expect(writes.filter((w) => w.method === 'chats.addMessage')).toEqual([])
    expect(readAfterWriteWarnings()).toEqual([])
  })

  it('the warning is live in this harness: a chats read after the notice does warn', async () => {
    const repos = realRepos(true)
    install(repos)

    await runWithJobScope('job-turn-control', async () => {
      await executeImageGenerationTool(
        { prompt: 'two lanterns on a jetty at night' },
        { userId: USER, profileId: PAINTER.id, chatId: CHAT_ID, callingParticipantId: SEAT },
      )
      await getChildRepositoriesProxy().chats.findById(CHAT_ID)
      flushPendingWrites()
    }, 'AUTONOMOUS_ROOM_TURN')

    expect(readAfterWriteWarnings()).toEqual([
      expect.objectContaining({ readMethod: 'chats.findById', table: 'chats' }),
    ])
  })
})
