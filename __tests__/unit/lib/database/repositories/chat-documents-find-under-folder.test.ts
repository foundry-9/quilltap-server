/**
 * The two lookups behind the document core's `chat_documents` sweep match a
 * path the same way: case-insensitively, so that a Document-Mode row recorded as
 * `Notes/a.md` is found for a move of `notes` (`findUnderFolder`, #147) and for
 * one of `notes/A.md` (`findByFilePath`). What they find are candidates: two
 * spellings can be two files, and the sweep tells them apart (`isAnotherFile`).
 * The SQL below them is in `chat-documents-reads-real-sqlite.test.ts`; here it
 * finds every row, so the fold alone decides.
 */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})

import { ChatDocumentsRepository } from '@/lib/database/repositories/chat-documents.repository'
import { sweepChatDocumentsAfterMove } from '@/lib/documents/core/move'

jest.mock('@/lib/doc-edit', () => ({ moveResolvedFile: jest.fn() }))
jest.mock('@/lib/mount-index/database-store', () => ({ moveDatabaseDocument: jest.fn(), DatabaseStoreError: jest.fn() }))
jest.mock('@/lib/documents/core/read', () => ({ statDocument: jest.fn(), pathTaken: jest.fn() }))
jest.mock('@/lib/documents/core/write', () => ({ afterDocumentWrite: jest.fn() }))

function repoWith(paths: string[]) {
  const rows = paths.map((filePath, i) => ({ id: `r${i}`, chatId: 'chat-1', scope: 'general', mountPoint: null, filePath }))
  const repo = new ChatDocumentsRepository()
  const stubs = repo as unknown as Record<'selectColumns' | 'findPlaces' | 'findByFilter' | 'findByFilterOrThrow' | 'readForUpdate' | 'update', jest.Mock>
  stubs.selectColumns = jest.fn().mockResolvedValue(rows)
  stubs.findPlaces = stubs.selectColumns
  // The store's own equality filter is exact: it knows nothing of casing.
  stubs.findByFilter = jest.fn(async (filter: { filePath?: string }) => rows.filter((r) => r.filePath === filter.filePath))
  stubs.findByFilterOrThrow = stubs.findByFilter
  stubs.readForUpdate = jest.fn(async (id: string) => rows.find((r) => r.id === id) ?? null)
  stubs.update = jest.fn(async (id: string, data: object) => ({ id, ...data }))
  return Object.assign(repo, { stubs })
}

describe('ChatDocumentsRepository.findUnderFolder', () => {
  it('finds a row recorded in another casing', async () => {
    const repo = repoWith(['Notes/a.md', 'Notes/sub/b.md', 'Other/c.md'])
    const found = await repo.findUnderFolder('notes')
    expect(found.map((r) => r.filePath)).toEqual(['Notes/a.md', 'Notes/sub/b.md'])
  })

  it('does not match a sibling that only shares the prefix', async () => {
    const repo = repoWith(['Notes/a.md', 'Notesbook/b.md'])
    const found = await repo.findUnderFolder('NOTES/')
    expect(found.map((r) => r.filePath)).toEqual(['Notes/a.md'])
  })
})

describe('ChatDocumentsRepository.findByFilePath', () => {
  it('finds a row recorded in another casing', async () => {
    const repo = repoWith(['Notes/Draft.md', 'Notes/Other.md'])
    const found = await repo.findByFilePath('notes/draft.MD')
    expect(found.map((r) => r.filePath)).toEqual(['Notes/Draft.md'])
  })

  it('finds a row recorded in the same casing', async () => {
    const repo = repoWith(['Notes/Draft.md', 'Notes/Other.md'])
    const found = await repo.findByFilePath('Notes/Draft.md')
    expect(found.map((r) => r.filePath)).toEqual(['Notes/Draft.md'])
  })

  it('does not match a path that only shares a prefix, or a file in the folder of that name', async () => {
    const repo = repoWith(['Notes/Draft.md.bak', 'Notes/Draft.md/inner.md', 'Notes/Draft'])
    await expect(repo.findByFilePath('notes/draft.md')).resolves.toEqual([])
  })

  it('matches the way the folder lookup does, for the same row', async () => {
    const repo = repoWith(['Élan/Résumé.md'])
    const byFile = await repo.findByFilePath('élan/résumé.md')
    const byFolder = await repo.findUnderFolder('élan')
    expect(byFile.map((r) => r.id)).toEqual(byFolder.map((r) => r.id))
    expect(byFile).toHaveLength(1)
  })
})

describe('the move sweep over the repository', () => {
  it('a move typed in another casing still updates the open row', async () => {
    const repo = repoWith(['Notes/Draft.md', 'Notes/Other.md'])

    const moved = await sweepChatDocumentsAfterMove(
      { scope: 'general', mountPoint: null, oldFilePath: 'NOTES/draft.md', newFilePath: 'Archive/Draft.md' },
      { repos: { chatDocuments: repo } as never },
    )

    expect(moved).toBe(1)
    expect(repo.stubs.update).toHaveBeenCalledTimes(1)
    expect(repo.stubs.update).toHaveBeenCalledWith('r0', { filePath: 'Archive/Draft.md', displayTitle: 'Draft.md' })
  })
})
