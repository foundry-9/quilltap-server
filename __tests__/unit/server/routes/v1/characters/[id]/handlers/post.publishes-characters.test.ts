/**
 * #874: every character action that changes what the lists or the character's
 * page show says so on the `characters` topic, so other windows follow. An
 * action that failed, or that writes nothing to the character, says nothing.
 */

import { handlePost } from '@/server/routes/v1/characters/[id]/handlers/post'
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service'
import { queryKeys } from '@/lib/query/keys'
import { publishRealtime } from '@/lib/realtime/bus'
import { queryKeysForTopic } from '@/lib/realtime/topic-map'
import { ReplaceInProgressError } from '@/lib/search-replace/run-lock'
import { runCharacterRename } from '@/lib/services/character-rename.service'
import { generateExternalPrompt } from '@/lib/services/external-prompt-generator.service'
import { runCharacterOptimizer } from '@/lib/services/character-optimizer.service'
import { readdressRehydratedVault } from '@/lib/startup/settle-legacy-file-references'

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/characters/archive-service', () => ({
  ...jest.requireActual('@/lib/characters/archive-service'),
  archiveCharacter: jest.fn(),
  rehydrateCharacter: jest.fn(),
}))
jest.mock('@/lib/startup/settle-legacy-file-references', () => ({ readdressRehydratedVault: jest.fn() }))
jest.mock('@/lib/services/character-rename.service', () => ({ runCharacterRename: jest.fn() }))
jest.mock('@/lib/services/external-prompt-generator.service', () => ({ generateExternalPrompt: jest.fn() }))
jest.mock('@/lib/services/character-optimizer.service', () => ({ runCharacterOptimizer: jest.fn() }))

const CHAR_ID = '00000000-0000-4000-8000-000000000003'
const OTHER_ID = '00000000-0000-4000-8000-000000000004'
const TAG_ID = '00000000-0000-4000-8000-000000000005'

const RENAME = { primaryRename: { oldValue: 'Percival', newValue: 'Peregrine' }, additionalReplacements: [], dryRun: false }

describe('POST /api/v1/characters/[id]: what is announced (#874)', () => {
  let characters: Record<string, jest.Mock>
  let ctx: any

  beforeEach(() => {
    jest.clearAllMocks()
    const character = { id: CHAR_ID, name: 'Percival Thrupp', archivedAt: null, controlledBy: 'llm' }
    const partner = { id: OTHER_ID, name: 'Odalys Finch', archivedAt: null, controlledBy: 'user' }
    characters = {
      findByIdRaw: jest.fn(async () => character),
      findById: jest.fn(async (id: string) => (id === OTHER_ID ? partner : character)),
      update: jest.fn(async () => character),
      setFavorite: jest.fn(async () => character),
      setControlledBy: jest.fn(async () => character),
      setCanBeCarina: jest.fn(async () => character),
      addTag: jest.fn(async () => character),
      removeTag: jest.fn(async () => character),
    }
    ctx = {
      user: { id: 'user-1' },
      repos: {
        characters,
        tags: { findById: jest.fn(async (id: string) => (id === TAG_ID ? { id: TAG_ID, name: 'dapper' } : null)) },
        chats: { findByCharacterId: jest.fn(async () => []) },
      },
    }
    jest.mocked(archiveCharacter).mockResolvedValue({ archiveFileId: 'bundle-1', pruneComplete: true } as never)
    jest.mocked(rehydrateCharacter).mockResolvedValue({ rehydrated: true, archiveBundleFileId: 'bundle-1', warnings: [] } as never)
    jest.mocked(readdressRehydratedVault).mockResolvedValue({ itemsUpdated: 0, warning: null })
    jest.mocked(generateExternalPrompt).mockResolvedValue({ success: true, prompt: 'A prompt', tokensUsed: 3 } as never)
    jest.mocked(runCharacterRename).mockResolvedValue({ summary: { total: 2 }, errors: [] } as never)
    jest.mocked(runCharacterOptimizer).mockResolvedValue(undefined as never)
  })

  const act = (action: string, body: Record<string, unknown> = {}) =>
    handlePost(
      new Request(`http://localhost/api/v1/characters/${CHAR_ID}?action=${action}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
      ctx as never,
      CHAR_ID,
    )

  it('uses a hint that reaches the character lists', () => {
    expect(queryKeysForTopic('characters', CHAR_ID)).toEqual(
      expect.arrayContaining([queryKeys.characters.lists, queryKeys.characters.detail(CHAR_ID)]),
    )
  })

  it.each([
    ['favorite', {}],
    ['avatar', { imageId: null }],
    ['add-tag', { tagId: TAG_ID }],
    ['remove-tag', { tagId: TAG_ID }],
    ['toggle-controlled-by', {}],
    ['toggle-carina', {}],
    ['set-default-partner', { partnerId: OTHER_ID }],
    ['archive', {}],
    ['rehydrate', {}],
    ['rename', RENAME],
  ])('announces the character once after %s', async (action, body) => {
    const res = await act(action, body)
    expect(res.ok).toBe(true)
    expect(jest.mocked(publishRealtime).mock.calls).toEqual([['characters', CHAR_ID]])
  })

  it.each([
    ['refresh-archive', {}],
    ['generate-external-prompt', null],
    ['optimize-stream', { connectionProfileId: OTHER_ID }],
  ])('says nothing after %s, which leaves the character alone', async (action, body) => {
    const res = await act(
      action,
      body ?? { connectionProfileId: OTHER_ID, systemPromptId: OTHER_ID, maxTokens: 4000 },
    )
    expect(res.ok).toBe(true)
    await res.text()
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('says nothing when the action is refused or fails', async () => {
    expect((await act('add-tag', { tagId: OTHER_ID })).status).toBe(404)
    expect((await act('set-default-partner', { partnerId: CHAR_ID })).status).toBe(400)
    characters.setFavorite.mockRejectedValue(new Error('disk on fire'))
    // The middleware answers it.
    await expect(act('favorite')).rejects.toThrow('disk on fire')
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('says nothing after a rename that wrote nothing: a dry run, no match, or a refusal', async () => {
    expect((await act('rename', { ...RENAME, dryRun: true })).status).toBe(200)
    jest.mocked(runCharacterRename).mockResolvedValue({ summary: { total: 0 }, errors: [] } as never)
    expect((await act('rename', RENAME)).status).toBe(200)
    jest.mocked(runCharacterRename).mockRejectedValue(new ReplaceInProgressError())
    expect((await act('rename', RENAME)).status).toBe(409)
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('still announces a rename that failed part-way, for the name is written first', async () => {
    jest.mocked(runCharacterRename).mockRejectedValue(new Error('disk on fire'))
    expect((await act('rename', RENAME)).status).toBe(500)
    expect(jest.mocked(publishRealtime).mock.calls).toEqual([['characters', CHAR_ID]])
  })
})
