/**
 * 4.13 additions through a new-account restore that live outside their own
 * tables:
 *
 *   - `cheapLLMSettings.outfitSelectionProfileId` — the Green Room's
 *     opening-outfit profile, a connection-profile id nested in an instance
 *     setting (the archived `chat_settings` row's column until 4.17), must
 *     follow the profile's new id as the setting is written;
 *   - Atlas entries — Markdown files in a store whose frontmatter `id`
 *     travels verbatim, so a picture's `files.linkedTo` keeps naming the
 *     entry, while the entry's `imageFileId` names a `files` row whose id IS
 *     renamed, so the restore plans a pointer fix once the vaults have landed.
 */

import { UuidRemapper } from '@/lib/backup/uuid-remapper'
import { instanceSettingValueRemapper, planItemImagePointerFixes, remapBackupData } from '@/lib/backup/restore/uuid-remap'
import { RESTORED_ITEM_PICTURES } from '@/lib/backup/item-picture-kinds'
import type { BackupData } from '@/lib/backup/types'

const ATLAS = RESTORED_ITEM_PICTURES.find((kind) => kind.family === 'atlas')!

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn(() => ({ debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn(), child: jest.fn() })),
    debug: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
  },
}))

const PROFILE_ID = 'a1111111-1111-4111-8111-111111111111'
const OUTFIT_PROFILE_ID = 'b2222222-2222-4222-8222-222222222222'
const ENTRY_ID = 'c3333333-3333-4333-8333-333333333333'
const PICTURE_ID = 'd4444444-4444-4444-8444-444444444444'
const SETTINGS_ID = 'e5555555-5555-4555-8555-555555555555'
const STAMP = '2026-11-01T00:00:00.000Z'

const ATLAS_ENTRY = [
  '---',
  `id: ${ENTRY_ID}`,
  'name: The Lighthouse',
  'aliases:',
  '  - the old light',
  'graphicPrompt: a white stone lighthouse on a black rock',
  `imageFileId: ${PICTURE_ID}`,
  `createdAt: ${STAMP}`,
  `updatedAt: ${STAMP}`,
  '---',
  'The keeper left in the spring and nobody has lit it since.',
  '',
].join('\n')

function backup(): BackupData {
  return {
    manifest: {} as BackupData['manifest'],
    characters: [],
    chats: [],
    tags: [],
    connectionProfiles: [
      { id: PROFILE_ID, name: 'Main', provider: 'OPENAI' },
      { id: OUTFIT_PROFILE_ID, name: 'Dresser', provider: 'OPENAI' },
    ] as unknown as BackupData['connectionProfiles'],
    imageProfiles: [],
    embeddingProfiles: [],
    memories: [],
    files: [{ id: PICTURE_ID, linkedTo: [ENTRY_ID], tags: [ENTRY_ID] }] as unknown as BackupData['files'],
    promptTemplates: [],
    roleplayTemplates: [],
    providerModels: [],
    projects: [],
    llmLogs: [],
    chatSettings: [
      {
        id: SETTINGS_ID,
        userId: 'old-user',
        cheapLLMSettings: {
          strategy: 'USER_DEFINED',
          userDefinedProfileId: PROFILE_ID,
          defaultCheapProfileId: null,
          outfitSelectionProfileId: OUTFIT_PROFILE_ID,
        },
      },
    ] as unknown as BackupData['chatSettings'],
    docMountPoints: [{ id: 'store-old', name: 'Store' }] as unknown as BackupData['docMountPoints'],
    docMountFiles: [{ id: 'docfile-1' }] as unknown as BackupData['docMountFiles'],
    docMountFileLinks: [
      { id: 'link-1', mountPointId: 'store-old', fileId: 'docfile-1', relativePath: 'Atlas/Places/The Lighthouse.md' },
    ] as unknown as BackupData['docMountFileLinks'],
    docMountDocuments: [
      { id: 'doc-1', fileId: 'docfile-1', content: ATLAS_ENTRY },
    ] as unknown as BackupData['docMountDocuments'],
  } as unknown as BackupData
}

/** The archived row's cheapLLMSettings as the restore writes the key, after the remap. */
function writtenCheapLLMSettings(data: BackupData, remapper: UuidRemapper): Record<string, unknown> {
  const archived = (data.chatSettings![0] as unknown as { cheapLLMSettings: Record<string, unknown> }).cheapLLMSettings
  return JSON.parse(instanceSettingValueRemapper(remapper)('cheapLLMSettings', JSON.stringify(archived)))
}

describe('the cheap LLM settings — outfitSelectionProfileId in a new-account restore', () => {
  it("follows the profile's new id", () => {
    const remapper = new UuidRemapper()
    const data = backup()
    const result = remapBackupData(data, remapper)
    const mapping = remapper.getMapping()
    const cheap = writtenCheapLLMSettings(result, remapper)

    expect(mapping[OUTFIT_PROFILE_ID]).toBeDefined()
    expect(cheap.outfitSelectionProfileId).toBe(mapping[OUTFIT_PROFILE_ID])
    expect(cheap.outfitSelectionProfileId).toBe(result.connectionProfiles[1].id)
    expect(cheap.userDefinedProfileId).toBe(result.connectionProfiles[0].id)
  })

  it('leaves an unset choice (the cheap LLM) unset', () => {
    const data = backup()
    ;(data.chatSettings![0] as unknown as { cheapLLMSettings: Record<string, unknown> })
      .cheapLLMSettings.outfitSelectionProfileId = null
    const remapper = new UuidRemapper()
    const result = remapBackupData(data, remapper)
    const cheap = writtenCheapLLMSettings(result, remapper)

    expect(cheap.outfitSelectionProfileId).toBeNull()
  })
})

describe('Atlas entries in a new-account restore', () => {
  it('carries the entry file verbatim, id and all', () => {
    const result = remapBackupData(backup(), new UuidRemapper())
    expect(result.docMountDocuments?.[0].content).toBe(ATLAS_ENTRY)
    expect(result.docMountFileLinks?.[0].relativePath).toBe('Atlas/Places/The Lighthouse.md')
  })

  it("keeps a picture's link to its entry while renaming the picture", () => {
    const remapper = new UuidRemapper()
    const result = remapBackupData(backup(), remapper)
    const picture = result.files![0]

    expect(picture.id).toBe(remapper.getMapping()[PICTURE_ID])
    expect(picture.linkedTo).toEqual([ENTRY_ID])
    expect(picture.tags).toEqual([ENTRY_ID])
  })

  it("plans the entry's picture pointer onto the file's new id, against the remapped store", () => {
    const remapper = new UuidRemapper()
    const original = backup()
    const fixes = planItemImagePointerFixes(original, remapper, ATLAS)
    const result = remapBackupData(original, remapper)

    expect(fixes).toEqual([
      {
        mountPointId: remapper.getMapping()['store-old'],
        sourceMountPointId: 'store-old',
        itemId: ENTRY_ID,
        relativePath: 'Atlas/Places/The Lighthouse.md',
        previousImageFileId: PICTURE_ID,
        imageFileId: result.files![0].id,
      },
    ])
  })

  it('plans nothing for a pointer naming a file the backup does not carry', () => {
    const data = backup()
    data.files = []
    expect(planItemImagePointerFixes(data, new UuidRemapper(), ATLAS)).toEqual([])
  })

  it('ignores a picture kept under Atlas/images/', () => {
    const data = backup()
    ;(data.docMountFileLinks![0] as { relativePath: string }).relativePath = 'Atlas/images/The Lighthouse.md'
    expect(planItemImagePointerFixes(data, new UuidRemapper(), ATLAS)).toEqual([])
  })
})

describe('Calliope in a new-account restore', () => {
  const CHAT_ID = 'f6666666-6666-4666-8666-666666666666'

  function withCalliope(): BackupData {
    const data = backup()
    data.instanceSettings = [
      { key: 'calliope', value: JSON.stringify({ connectionProfileId: PROFILE_ID, maxAgentTurns: 9 }) },
      { key: 'brahmaConsole', value: JSON.stringify({ inlineConnectionProfileId: OUTFIT_PROFILE_ID, maxAgentTurns: 10 }) },
    ] as unknown as BackupData['instanceSettings']
    data.chats = [
      {
        id: CHAT_ID,
        userId: 'old-user',
        participants: [],
        title: 'A Word with the Muse',
        chatType: 'calliope',
        themeDraftId: 'rains',
        consoleConnectionProfileId: PROFILE_ID,
        messages: [],
        createdAt: STAMP,
        updatedAt: STAMP,
      },
    ] as unknown as BackupData['chats']
    return data
  }

  it("her setting follows the profile's new id, as Brahma's does", () => {
    const remapper = new UuidRemapper()
    const result = remapBackupData(withCalliope(), remapper)
    const mapping = remapper.getMapping()
    const remap = instanceSettingValueRemapper(remapper)
    const setting = (key: string) => {
      const row = result.instanceSettings!.find((r) => r.key === key)!
      return JSON.parse(remap(row.key, row.value))
    }
    expect(setting('calliope')).toEqual({ connectionProfileId: mapping[PROFILE_ID], maxAgentTurns: 9 })
    expect(setting('brahmaConsole').inlineConnectionProfileId).toBe(mapping[OUTFIT_PROFILE_ID])
  })

  it("the memory consolidation profile follows the profile's new id too (#590)", () => {
    const data = withCalliope()
    data.instanceSettings = [
      ...(data.instanceSettings ?? []),
      { key: 'memoryConsolidation', value: JSON.stringify({ enabled: true, connectionProfileId: PROFILE_ID }) },
    ] as unknown as BackupData['instanceSettings']
    const remapper = new UuidRemapper()
    const result = remapBackupData(data, remapper)
    const row = result.instanceSettings!.find((r) => r.key === 'memoryConsolidation')!
    const value = JSON.parse(instanceSettingValueRemapper(remapper)(row.key, row.value))
    expect(value).toEqual({ enabled: true, connectionProfileId: remapper.getMapping()[PROFILE_ID] })
    expect(value.connectionProfileId).not.toBe(PROFILE_ID)
  })

  it('a conversation keeps its type and its draft, which is a folder name, not a row id', () => {
    const result = remapBackupData(withCalliope(), new UuidRemapper())
    expect(result.chats[0]).toMatchObject({ chatType: 'calliope', themeDraftId: 'rains' })
    expect(result.chats[0].id).not.toBe(CHAT_ID)
  })
})
