/**
 * A `.qtap` re-import gives a scene close a new id when its own is taken
 * (beside the original chat), and the imported memories follow it (M12,
 * 4.19.0 bug hunt). Before, they kept the original close's id, so removing
 * the imported close missed them and their recall handle opened the original
 * chat's stretch.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

import { importMemories } from '@/lib/import/quilltap-import/import-entities'
import { createIdMappingState } from '@/lib/import/quilltap-import/types'
import { getRepositories } from '@/lib/repositories/factory'

const CHARACTER = '11111111-1111-4111-8111-111111111111'
const CLOSE_SOURCE = '22222222-2222-4222-8222-222222222222'
const CLOSE_NEW = '33333333-3333-4333-8333-333333333333'
const CLOSE_UNMAPPED = '44444444-4444-4444-8444-444444444444'

function memory(id: string, sceneCloseId: string | null) {
  return {
    id, characterId: CHARACTER, aboutCharacterId: null, chatId: null,
    content: 'Odile hid the brass key under the stair.', summary: 'The brass key',
    tags: [], relatedMemoryIds: [], sceneCloseId,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }
}

it('remaps sceneCloseId through the closes the import re-keyed, and keeps the rest', async () => {
  jest.mocked(getRepositories).mockReturnValue({ characters: { findByIdRaw: jest.fn(async (id: string) => ({ id, archivedAt: null })) } } as never)
  const create = jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({ ...data, id: opts?.id ?? 'new' }))
  const idMaps = createIdMappingState()
  idMaps.sceneCloses.set(CLOSE_SOURCE, CLOSE_NEW)

  await importMemories(
    [memory('m1', CLOSE_SOURCE), memory('m2', CLOSE_UNMAPPED), memory('m3', null)] as never,
    { conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: true } as never,
    idMaps,
    { memories: { create } } as never,
    [],
  )

  expect(create.mock.calls.map(([data]) => data.sceneCloseId)).toEqual([CLOSE_NEW, CLOSE_UNMAPPED, null])
})
