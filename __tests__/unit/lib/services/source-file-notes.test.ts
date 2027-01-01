/**
 * Summon From Lore and the AI Wizard say which source files they cut or left
 * out. The real file reader runs here, over stored bytes that the test holds;
 * only the model and the bytes themselves are stand-ins.
 */

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream'
import { getCharacterGenerationSettings } from '@/lib/instance-settings'
import { createLLMProvider } from '@/lib/llm'
import { readMountFileBytes } from '@/lib/mount-index/read-file'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types'
import { runAIImportStreaming, type AIImportRequest } from '@/lib/services/ai-import.service'
import { runCharacterWizardStreaming, type WizardRequest } from '@/lib/services/character-wizard.service'
import { isPluginSystemInitialized } from '@/lib/startup'

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }))
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { isInitialized: jest.fn() },
  getAttachmentSupport: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }))
jest.mock('@/lib/mount-index/read-file', () => ({ readMountFileBytes: jest.fn() }))

const LIMIT = 50_000
const TAIL = 'Ada sells the bookshop.'
const CUT = 'Only the first 50,000 characters were read; the rest never left the valise.'
const UNREAD = 'Failed to download file from storage'
const LOOKUP_FAILED = 'The file could not be fetched from the stacks — do try again.'

/** What each file holds; an error is what reading its bytes throws. */
const FILES: Record<string, string | Error> = {
  'whole.txt': 'Ada keeps a bookshop. '.padEnd(LIMIT, 'w'),
  'long.txt': 'Ada keeps bees. '.padEnd(LIMIT, 'l') + TAIL,
  'broken.txt': Object.assign(new Error("EACCES: permission denied, open '/stacks/broken.txt'"), { code: 'EACCES' }),
  'blank.txt': ' \n\n',
  'face.webp': 'not looked at',
}

const link = (name: string) =>
  ({
    id: name,
    fileId: `content-of-${name}`,
    mountPointId: 'mp-uploads',
    relativePath: name,
    fileName: name,
    originalFileName: name,
    originalMimeType: name.endsWith('.webp') ? 'image/webp' : 'text/plain',
    fileSizeBytes: 40,
  }) as unknown as DocMountFileLinkWithContent

interface Heard {
  type: string
  note?: unknown
  error?: string
  result?: unknown
  fullContent?: Record<string, unknown>
}

let repos: FakeRepositories
let events: Heard[]
let prompts: string[]
const hear = (event: Heard) => void events.push(event)
const notes = () => events.filter((event) => event.type === 'source_note').map((event) => event.note)
const placeOf = (type: string) => events.findIndex((event) => event.type === type)
const last = () => events[events.length - 1]

beforeEach(() => {
  events = []
  prompts = []
  repos = useFakeRepositories({
    connections: {
      findById: async () => ({ id: 'profile-1', name: 'House model', provider: 'TEST', modelName: 'm' }) as unknown as ConnectionProfile,
    },
    docMountFileLinks: { findByIdsWithContent: async (ids) => ids.filter((id) => id in FILES).map(link) },
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
  })
  jest.mocked(readMountFileBytes).mockImplementation(async (_store, name) => {
    const held = FILES[name]
    if (held instanceof Error) throw held
    return { bytes: Buffer.from(held) } as never
  })
  // The first two answers carry the name; the rest are prose, so those steps fail and the run goes on.
  const sendMessage = async (params: { messages: Array<{ content: string }> }) => {
    prompts.push(params.messages.map((message) => message.content).join('\n'))
    return { content: prompts.length <= 2 ? '{"name":"Ada Marsh"}' : 'I had rather not.', finishReason: 'stop' }
  }
  jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never)
  jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
  jest.mocked(providerRegistry.isInitialized).mockReturnValue(true)
  jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls: 1 })
})

describe('Summon From Lore', () => {
  const summon = (sourceFileIds: string[], sourceText = '') => {
    const request: AIImportRequest = { profileId: 'profile-1', sourceFileIds, sourceText, includeMemories: false, includeChats: false }
    return runAIImportStreaming(request, 'user-1', repos.container, hear)
  }
  const madeACharacter = () => {
    expect(last()).toMatchObject({ type: 'done', result: expect.anything() })
    expect(last().error).toBeUndefined()
  }

  it('names the file it cut and the one it could not read, and goes on', async () => {
    await summon(['long.txt', 'whole.txt', 'broken.txt'])

    expect(notes()).toEqual([
      { filename: 'long.txt', kind: 'cut', detail: CUT },
      { filename: 'broken.txt', kind: 'skipped', detail: UNREAD },
    ])
    expect(events.map((event) => event.type).slice(0, 4)).toEqual(['start', 'source_note', 'source_note', 'step_start'])
    madeACharacter()
    expect(prompts[0]).toContain('=== Source File: long.txt ===\nAda keeps bees.')
    expect(prompts[0]).toContain('=== Source File: whole.txt ===\nAda keeps a bookshop.')
    expect(prompts[0]).not.toContain(TAIL)
    expect(prompts[0]).not.toContain('broken.txt')
    expect(prompts[0]).not.toContain('valise')
  })

  it('says nothing of files it read whole', async () => {
    await summon(['whole.txt'])

    expect(notes()).toEqual([])
    madeACharacter()
  })

  it('gives the reason before the error when there was nothing else to read', async () => {
    await summon(['broken.txt'])

    expect(notes()).toEqual([{ filename: 'broken.txt', kind: 'skipped', detail: UNREAD }])
    expect(last()).toMatchObject({ type: 'done', error: expect.stringMatching(/^No source material provided/) })
    expect(placeOf('source_note')).toBeLessThan(placeOf('done'))
    expect(prompts).toEqual([])
  })

  it('counts a blank file as left out', async () => {
    await summon(['blank.txt'], 'Ada keeps the ferry.')

    expect(notes()).toEqual([{ filename: 'blank.txt', kind: 'skipped', detail: 'The file holds not a single word.' }])
    expect(prompts[0]).not.toContain('blank.txt')
    madeACharacter()
  })

  it('says so of a file that is gone', async () => {
    await summon(['gone.txt'], 'Ada keeps the ferry.')

    expect(notes()).toEqual([{ filename: 'An uploaded file', kind: 'skipped', detail: 'No such file could be found in the stacks.' }])
    madeACharacter()
  })

  it('does not call a file gone when the database could not be read', async () => {
    repos.failReads('docMountFileLinks', 'findByIdsWithContent')

    await summon(['whole.txt'], 'Ada keeps the ferry.')

    expect(notes()).toEqual([{ filename: 'An uploaded file', kind: 'skipped', detail: LOOKUP_FAILED }])
    madeACharacter()
  })

  it('goes on without a file whose reading throws', async () => {
    // A picture's caption is given out only once its store is known to be in sight.
    repos.failReads('docMountPoints', 'findById')

    await summon(['face.webp'], 'Ada keeps the ferry.')

    expect(notes()).toEqual([{ filename: 'face.webp', kind: 'skipped', detail: LOOKUP_FAILED }])
    madeACharacter()
  })
})

describe('the AI Wizard', () => {
  const write = (documentId: string) => {
    const request = {
      primaryProfileId: 'profile-1',
      sourceType: 'document',
      documentId,
      characterName: 'Ada Marsh',
      existingData: {},
      background: '',
      fieldsToGenerate: ['description'],
    } as WizardRequest
    return runCharacterWizardStreaming(request, 'user-1', repos.container, hear)
  }

  it('says that it cut a long document, before it writes the first field', async () => {
    await write('long.txt')

    expect(notes()).toEqual([{ filename: 'long.txt', kind: 'cut', detail: CUT }])
    expect(placeOf('source_note')).toBeLessThan(placeOf('field_start'))
    expect(last().error).toBeUndefined()
    expect(last().fullContent?.description).toBeTruthy()
  })

  it('says that a blank document held nothing, and goes on', async () => {
    await write('blank.txt')

    expect(notes()).toEqual([{ filename: 'blank.txt', kind: 'skipped', detail: 'The file holds not a single word.' }])
    expect(last().fullContent?.description).toBeTruthy()
  })

  it('says nothing of a document it read whole', async () => {
    await write('whole.txt')

    expect(notes()).toEqual([])
    expect(last().fullContent?.description).toBeTruthy()
  })

  it('still stops when its document cannot be read', async () => {
    await write('broken.txt')

    expect(notes()).toEqual([])
    expect(last()).toMatchObject({ type: 'done', error: UNREAD })
    expect(prompts).toEqual([])
  })
})
