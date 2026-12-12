/**
 * Import order for stored-file references (refactor 4.17 Phase 5).
 *
 * An older bundle names pictures by `files.id`. Every step that translates a
 * reference through `idMaps.storedFiles` (the avatar and disguise timelines,
 * then `reconcileRelationships` for avatars, backdrops and attachments) must
 * run after the steps that fill the map for those ids: the file library
 * (`importFiles`) and the wardrobe pictures' read-only pre-map
 * (`mapWardrobePictureLinks`). Writing the wardrobe picture rows still waits
 * for reconciliation, which points the character at its imported vault.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logger', () => ({
  logger: { child: jest.fn().mockReturnValue({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }) },
}))

const order: string[] = []
const record = (step: string, value: unknown = 0) => jest.fn(async () => {
  order.push(step)
  return value
})
jest.mock('@/lib/import/quilltap-import/import-files', () => ({
  importFiles: (...args: unknown[]) => (jest.requireMock('@/lib/import/quilltap-import/import-files') as any).__impl(...args),
  __impl: jest.fn(),
}))
jest.mock('@/lib/import/quilltap-import/import-avatar-timeline', () => ({ importAvatarTimeline: jest.fn() }))
jest.mock('@/lib/import/quilltap-import/import-disguise-timeline', () => ({ importDisguiseTimeline: jest.fn() }))
jest.mock('@/lib/import/quilltap-import/import-wardrobe-images', () => ({
  importWardrobeItemImages: jest.fn(),
  mapWardrobePictureLinks: jest.fn(),
}))
jest.mock('@/lib/import/quilltap-import/reconcile', () => ({
  ...jest.requireActual('@/lib/import/quilltap-import/reconcile'),
  reconcileRelationships: jest.fn(),
}))

import { executeImport } from '@/lib/import/quilltap-import-service'
import { getRepositories } from '@/lib/repositories/factory'
import { importAvatarTimeline } from '@/lib/import/quilltap-import/import-avatar-timeline'
import { importDisguiseTimeline } from '@/lib/import/quilltap-import/import-disguise-timeline'
import { importWardrobeItemImages, mapWardrobePictureLinks } from '@/lib/import/quilltap-import/import-wardrobe-images'
import { reconcileRelationships } from '@/lib/import/quilltap-import/reconcile'
import {
  createMockExportManifest,
  createMockExportedCharacter,
  generateId,
} from '../../fixtures/test-factories'
import { createMockUserRepositories, createMockGlobalRepositories, configureCreate } from '../../fixtures/mock-repositories'
import { plainRepositoryMocks } from '../../../../helpers/plain-repository-mocks'

beforeEach(() => {
  order.length = 0
  jest.clearAllMocks()
  const userRepos = createMockUserRepositories()
  const globalRepos = createMockGlobalRepositories()
  configureCreate(userRepos.characters.create)
  configureCreate(userRepos.chats.create)
  ;(getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos))
  ;(jest.requireMock('@/lib/import/quilltap-import/import-files') as any).__impl.mockImplementation(record('importFiles', { files: 1, skipped: 0 }))
  jest.mocked(importAvatarTimeline).mockImplementation(record('avatarTimeline') as never)
  jest.mocked(importDisguiseTimeline).mockImplementation(record('disguiseTimeline') as never)
  jest.mocked(mapWardrobePictureLinks).mockImplementation(record('mapWardrobePictureLinks') as never)
  jest.mocked(reconcileRelationships).mockImplementation(record('reconcile') as never)
  jest.mocked(importWardrobeItemImages).mockImplementation(record('importWardrobeItemImages') as never)
})

it('fills the stored-file map before any step translates through it', async () => {
  const character = createMockExportedCharacter()
  const chatId = generateId()
  await executeImport(generateId(), {
    manifest: createMockExportManifest({ exportType: 'characters' }),
    data: {
      characters: [character],
      files: [{ id: generateId(), originalFilename: 'chart.png' }],
      avatarTimeline: [{ id: generateId(), chatId, characterId: character.id, imageId: generateId() }],
      disguiseTimeline: [{ id: generateId(), chatId, participantId: generateId() }],
    },
  } as any, { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false })

  const at = (step: string) => {
    expect(order).toContain(step)
    return order.indexOf(step)
  }
  for (const translator of ['avatarTimeline', 'disguiseTimeline', 'reconcile']) {
    expect(at('importFiles')).toBeLessThan(at(translator))
    expect(at('mapWardrobePictureLinks')).toBeLessThan(at(translator))
  }
  expect(at('reconcile')).toBeLessThan(at('importWardrobeItemImages'))
})
