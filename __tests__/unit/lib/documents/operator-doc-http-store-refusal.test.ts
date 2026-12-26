/**
 * A document's store that is being converted, or is disabled, takes no write
 * (#424). The document core refuses with a `FileOpError('CONFLICT')` naming
 * the store and the reason; the operator's document routes (Document Mode's
 * autosave, its rename, delete and "new document") answer that as a 423
 * (Locked) carrying the store's own sentence. Not a 500, and not a 409: on
 * these routes a 409 is "the document changed elsewhere", which makes the pane
 * re-read the stored copy, or "a file already has that name".
 */

import {
  deleteDocumentResponse,
  openDocumentResponse,
  renameDocumentResponse,
  writeDocumentResponse,
} from '@/lib/documents/operator-doc-http'
import { deleteDocument, renameDocument } from '@/lib/documents/core'
import { openDocumentFile, resolveOperatorDocPath, writeDocumentFile } from '@/lib/documents/operator-doc-actions'
import { FileOpError } from '@/lib/mount-index/file-op-error'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/documents/core', () => {
  class DocumentConflictError extends Error {}
  class DocumentMissingError extends Error {}
  class DocumentReadOnlyError extends Error {}
  return {
    DocumentConflictError,
    DocumentMissingError,
    DocumentReadOnlyError,
    computeRenameTarget: jest.fn(),
    deleteDocument: jest.fn(),
    readDocument: jest.fn(),
    renameDocument: jest.fn(),
    viewTargetFor: jest.fn(),
  }
})

jest.mock('@/lib/documents/operator-doc-actions', () => ({
  resolveOperatorDocPath: jest.fn(),
  openDocumentFile: jest.fn(),
  writeDocumentFile: jest.fn(),
}))

const REFUSAL =
  'Cannot write to the document store "Lore": it is being written back to a folder. Try again once the conversion has finished.'
const refusal = () => new FileOpError(REFUSAL, 'CONFLICT')

const ctx = {} as never
const log = { subject: 'document', fields: { chatId: 'chat-1' } }
const target = { filePath: 'notes/a.md', scope: 'document_store' as const, mountPoint: 'mp-1' }
const resolved = {
  absolutePath: '',
  scope: 'document_store',
  mountPointId: 'mp-1',
  mountPointName: 'Lore',
  mountType: 'database',
  relativePath: 'notes/a.md',
} as never

async function expectStoreRefusal(outcome: { ok: boolean; response?: Response }): Promise<void> {
  expect(outcome.ok).toBe(false)
  expect(outcome.response!.status).toBe(423)
  expect((await outcome.response!.json()).error).toBe(REFUSAL)
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(resolveOperatorDocPath).mockResolvedValue(resolved)
})

describe('a document whose store refuses the write', () => {
  it('an autosave is a 423 with the store\'s reason', async () => {
    jest.mocked(writeDocumentFile).mockRejectedValue(refusal())
    await expectStoreRefusal(await writeDocumentResponse(ctx, { ...target, content: '# A' }, log) as never)
  })

  it('a new blank document is a 423', async () => {
    jest.mocked(openDocumentFile).mockRejectedValue(refusal())
    await expectStoreRefusal(await openDocumentResponse(ctx, { scope: 'document_store', mountPoint: 'mp-1' } as never, log) as never)
  })

  it('a rename is a 423', async () => {
    jest.mocked(renameDocument).mockRejectedValue(refusal())
    await expectStoreRefusal(await renameDocumentResponse(
      ctx,
      resolved,
      { scope: 'document_store', mountPoint: 'mp-1', oldFilePath: 'notes/a.md', newFilePath: 'notes/b.md' },
      log,
    ) as never)
  })

  it('a rename undone because a file was saved over meanwhile is a 423 that says so (#1109)', async () => {
    const reason = 'Another file was saved at the destination while a.md was being moved. Both files were kept, and a.md is still where it was.'
    jest.mocked(renameDocument).mockRejectedValue(new FileOpError(reason, 'CONFLICT'))
    const outcome = await renameDocumentResponse(
      ctx,
      resolved,
      { scope: 'document_store', mountPoint: 'mp-1', oldFilePath: 'notes/a.md', newFilePath: 'notes/b.md' },
      log,
    )
    expect(outcome.ok).toBe(false)
    const { response } = outcome as { response: Response }
    expect(response.status).toBe(423)
    expect((await response.json()).error).toBe(reason)
  })

  it('a delete is a 423', async () => {
    jest.mocked(deleteDocument).mockRejectedValue(refusal())
    await expectStoreRefusal(await deleteDocumentResponse(resolved, target, log) as never)
  })

  it('any other FileOpError is still a server error', async () => {
    jest.mocked(writeDocumentFile).mockRejectedValue(new FileOpError('Checksum mismatch after write', 'VERIFY_FAILED'))
    const outcome = await writeDocumentResponse(ctx, { ...target, content: '# A' }, log)
    expect(outcome.ok).toBe(false)
    expect((outcome as { response: Response }).response.status).toBe(500)
  })
})
