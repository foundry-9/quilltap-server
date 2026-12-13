/**
 * @jest-environment node
 *
 * `extractFileContent` reads a stored file from its link and meta (refactor
 * 4.17 Phase 8 part 2): a file stored with no `files` row (the wizard's and
 * AI Import's uploads from then on) extracts the same as one with a row, and
 * an older image whose description lives only on its row still answers it.
 */

import { extractFileContent } from '@/lib/services/file-content-extractor'
import { readStoredFileBytes } from '@/lib/files/stored-file-ref'
import type { StoredFileRecord } from '@/lib/files/stored-file-records'
import type { StoredFileCaptionRepos } from '@/lib/files/stored-file-caption'
import type { DocMountLinkMeta } from '@/lib/schemas/mount-index.types'

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  log.child.mockReturnValue(log)
  return { logger: log }
})

jest.mock('@/lib/files/stored-file-ref', () => ({
  readStoredFileBytes: jest.fn(),
  // The caption helper's row read for links with no caption of their own.
  findFileRowsForIds: jest.fn(),
}))

const { findFileRowsForIds } = jest.requireMock('@/lib/files/stored-file-ref') as { findFileRowsForIds: jest.Mock }
const mockRead = readStoredFileBytes as jest.Mock
const repos = {} as unknown as StoredFileCaptionRepos

function record(link: Record<string, unknown>, meta: Partial<DocMountLinkMeta> | null = null): StoredFileRecord {
  return {
    linkId: link.id as string,
    link: { mountPointId: 'mp', relativePath: link.fileName, originalFileName: null, originalMimeType: null, description: null, fileSizeBytes: 10, ...link },
    meta: meta ? ({ linkId: link.id, category: 'IMAGE', source: 'UPLOADED', tags: [], ...meta } as DocMountLinkMeta) : null,
  } as unknown as StoredFileRecord
}

describe('extractFileContent on a stored file', () => {
  beforeEach(() => {
    mockRead.mockReset()
    findFileRowsForIds.mockReset()
    findFileRowsForIds.mockResolvedValue(new Map())
  })

  it('answers an image by its link caption, reading no bytes', async () => {
    const result = await extractFileContent(
      record({ id: 'img', fileName: 'kettle.webp', description: 'A kettle on a windowsill.' }, { width: 640, height: 480 }),
      repos,
    )
    expect(result).toEqual({ success: true, content: 'A kettle on a windowsill.', contentType: 'image_description' })
    expect(mockRead).not.toHaveBeenCalled()
    expect(findFileRowsForIds).not.toHaveBeenCalled()
  })

  it('answers an image with no caption by its name and the meta dimensions', async () => {
    const result = await extractFileContent(
      record({ id: 'img', fileName: 'kettle.webp', originalFileName: 'kettle.png' }, { width: 640, height: 480 }),
      repos,
    )
    expect(result.content).toBe('[Image: kettle.png (640x480)]')
  })

  it('answers an older image by the description its files row holds when the link has none', async () => {
    findFileRowsForIds.mockResolvedValue(new Map([['img', { id: 'row-1', description: 'Described before the link carried it.' }]]))
    const result = await extractFileContent(record({ id: 'img', fileName: 'old.webp' }, { width: null, height: null }), repos)
    expect(result.content).toBe('Described before the link carried it.')
    expect(findFileRowsForIds).toHaveBeenCalledWith(['img'], repos)
  })

  it('reads a text file\'s bytes from its link', async () => {
    mockRead.mockResolvedValue({ bytes: Buffer.from('Notes on the lighthouse keeper.') })
    const result = await extractFileContent(
      record({ id: 'txt', fileName: 'notes.txt', originalMimeType: 'text/plain' }),
      repos,
    )
    expect(result.success).toBe(true)
    expect(result.content).toContain('Notes on the lighthouse keeper.')
    expect(mockRead).toHaveBeenCalledWith(expect.objectContaining({ id: 'txt' }))
  })

  it('reports a failure when the bytes cannot be read', async () => {
    mockRead.mockResolvedValue(null)
    const result = await extractFileContent(record({ id: 'txt', fileName: 'notes.txt', originalMimeType: 'text/plain' }), repos)
    expect(result).toEqual({ success: false, contentType: 'error', error: 'Failed to download file from storage' })
  })

  it('refuses a file over the size limit by the link\'s size', async () => {
    const result = await extractFileContent(
      record({ id: 'big', fileName: 'big.txt', originalMimeType: 'text/plain', fileSizeBytes: 11 * 1024 * 1024 }),
      repos,
    )
    expect(result.success).toBe(false)
    expect(mockRead).not.toHaveBeenCalled()
  })
})
