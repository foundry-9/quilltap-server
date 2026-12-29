/**
 * A brief tells the model not to repeat a search that found nothing. It may
 * say that only of a search that was made: when the documents or the messages
 * could not be read, there is no brief and the run searches for itself.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ warn: jest.fn(), debug: jest.fn(), info: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/tools/handlers/brahma-lookup-handler', () => ({ executeLookupMessagesTool: jest.fn() }))
jest.mock('../documents', () => ({ findDocuments: jest.fn() }))

import { safeQuery } from '@/lib/database/repositories/safe-query'
import { executeLookupMessagesTool } from '@/lib/tools/handlers/brahma-lookup-handler'
import { sqliteError } from '../../../__tests__/helpers/sqlite-fault'
import { buildLoreBrief, buildScenarioBrief } from '../brief'
import { findDocuments } from '../documents'

const nothing = { ok: true as const, text: 'No file.', data: { hits: [], total: 0, unread: [] as string[] } }

beforeEach(() => {
  jest.mocked(findDocuments).mockReset().mockResolvedValue(nothing)
  jest.mocked(executeLookupMessagesTool).mockReset().mockResolvedValue({ success: true, conversations: [] })
})

it('says that nothing mentions the subject when both searches were made', async () => {
  const brief = await buildLoreBrief('the lantern', { userId: 'u' })
  expect(brief).toContain('No file in any store mentions')
  expect(brief).toContain('No conversation mentions "the lantern"')
})

it('is not written when the messages could not be searched', async () => {
  jest.mocked(executeLookupMessagesTool).mockResolvedValue({ success: false, error: 'lookup_messages failed: disk I/O error' })
  expect(await buildLoreBrief('the lantern', { userId: 'u' })).toBe('')
})

it('is not written when the documents could not be read', async () => {
  // As a repository fails: it answers its fallback outside the strict scope.
  jest.mocked(findDocuments).mockImplementation(async () => {
    await safeQuery(async () => { throw sqliteError('SQLITE_IOERR_READ') }, 'Error finding', {}, [])
    return nothing
  })
  expect(await buildLoreBrief('the lantern', { userId: 'u' })).toBe('')
  expect(await buildScenarioBrief({ kind: 'everything' }, 'the harbor', { userId: 'u' })).toBe('')
})

it('does not tell the run to stop looking when a store could not be looked in', async () => {
  jest.mocked(findDocuments).mockResolvedValue({ ...nothing, data: { hits: [], total: 0, unread: ['store-damaged'] } })
  for (const brief of [await buildLoreBrief('the lantern', { userId: 'u' }), await buildScenarioBrief({ kind: 'everything' }, 'the harbor', { userId: 'u' })]) {
    expect(brief).toContain('1 document store could not be read')
    expect(brief).not.toContain('do not search the stores for it again')
  }
})
