/**
 * The Scriptorium's store writes (addresses, methods, bodies, the server's own
 * refusal), the toasts and delete question, and what the two forms send.
 */

import {
  convertCompleteMessage,
  convertDocumentStore,
  createDocumentStore,
  deconvertCompleteMessage,
  deconvertDocumentStore,
  deleteDocumentStore,
  deleteStoreQuestion,
  newStoreBody,
  scanCompleteMessage,
  scanDocumentStore,
  storeChanges,
  updateDocumentStore,
  type DocumentStore,
  type DocumentStoreForm,
} from '@/lib/library/document-stores'
import { apiErrorMessage } from '@/lib/query/fetcher'

const originalFetch = global.fetch
const fetchMock = jest.fn()

beforeEach(() => {
  fetchMock.mockReset()
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ done: true }) })
  global.fetch = fetchMock as unknown as typeof fetch
})
afterAll(() => {
  global.fetch = originalFetch
})

const JSON_HEADERS = { 'Content-Type': 'application/json' }

describe('writes', () => {
  it('creates a store', async () => {
    const data = { name: 'Notes', basePath: '' }
    await expect(createDocumentStore(data)).resolves.toEqual({ done: true })
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/mount-points', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(data),
    })
  })

  it('edits and deletes a store by its encoded id', async () => {
    await updateDocumentStore('a/b', { enabled: false })
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/mount-points/a%2Fb', {
      method: 'PATCH',
      headers: JSON_HEADERS,
      body: '{"enabled":false}',
    })
    await deleteDocumentStore('s1')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/mount-points/s1', { method: 'DELETE' })
  })

  it('scans, converts and deconverts through their actions', async () => {
    await scanDocumentStore('s1')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/mount-points/s1?action=scan', { method: 'POST' })
    await convertDocumentStore('s1')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/mount-points/s1?action=convert', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: '{}',
    })
    await deconvertDocumentStore('s1', '/tmp/out')
    expect(fetchMock).toHaveBeenLastCalledWith('/api/v1/mount-points/s1?action=deconvert', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: '{"targetPath":"/tmp/out"}',
    })
  })

  it('throws a refusal carrying the server’s sentence', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 409, statusText: '', json: async () => ({ error: 'That name is taken.' }) })
    const err = await createDocumentStore({ name: 'notes', basePath: '' }).catch((e) => e)
    expect(apiErrorMessage(err, 'Failed')).toBe('That name is taken.')
  })
})

describe('toasts', () => {
  it('counts a scan', () => {
    const scanResult = { filesScanned: 3, filesNew: 0, filesModified: 0, filesDeleted: 0, chunksCreated: 0, errors: [] }
    expect(scanCompleteMessage({ scanResult, embeddingJobsEnqueued: 0 })).toBe(
      'Scan complete: 3 files scanned, 0 embedding jobs queued',
    )
    expect(scanCompleteMessage({ scanResult, embeddingJobsEnqueued: 0, warning: 'No jobs were queued.' })).toMatch(/files scanned\. No jobs were queued\.$/)
    expect(scanCompleteMessage({ scanResult, embeddingJobsEnqueued: 7 })).toContain('7 embedding jobs queued')
    expect(scanCompleteMessage({ scanResult: { ...scanResult, filesScanned: 1 }, embeddingJobsEnqueued: 1 })).toBe(
      'Scan complete: 1 file scanned, 1 embedding job queued',
    )
  })

  const converted = { mountPointId: 's', filesMigrated: 1, documentsWritten: 1, blobsWritten: 0, filesSkipped: 0, errors: [] }

  it('tells of a clean conversion, naming the originals’ folder when known', () => {
    expect(convertCompleteMessage({ convertResult: converted })).toBe(
      'Converted to database: 1 file migrated. Your original files remain on disk.',
    )
    expect(convertCompleteMessage({ convertResult: converted, previousBasePath: '/n' })).toBe(
      'Converted to database: 1 file migrated. Your original files at /n remain on disk and are yours to keep or delete.',
    )
  })

  it('counts blobs, skips and errors when there are any', () => {
    const e = { relativePath: 'a', error: 'x' }
    expect(convertCompleteMessage({ convertResult: { ...converted, leftBesideUploads: ['a.md'] } })).toMatch(/ Not in the store, because an uploaded file has the same name: a\.md\.$/)
    expect(convertCompleteMessage({ convertResult: { ...converted, leftBesideUploads: ['a.md', 'b.md', 'c.md', 'd.md'] } })).toMatch(/ a\.md, b\.md, c\.md and 1 more\.$/)
    const one = convertCompleteMessage({ convertResult: { ...converted, filesMigrated: 2, blobsWritten: 1, filesSkipped: 4, errors: [e] } })
    expect(one).toContain('2 files migrated, 1 binary blob, 4 skipped, 1 error.')
    const many = convertCompleteMessage({ convertResult: { ...converted, filesMigrated: 0, blobsWritten: 2, errors: [e, e] } })
    expect(many).toContain('0 files migrated, 2 binary blobs, 2 errors.')
  })

  it('tells where a store was written out to', () => {
    const base = { mountPointId: 's', foldersWritten: 0, bytesWritten: 1, errors: [] }
    expect(deconvertCompleteMessage({ ...base, filesWritten: 1, blobsWritten: 0 }, '/out')).toBe(
      'Deconverted to filesystem: 1 document written to /out',
    )
    expect(deconvertCompleteMessage({ ...base, filesWritten: 2, blobsWritten: 1 }, '/out')).toContain('2 documents, 1 blob written')
    expect(deconvertCompleteMessage({ ...base, filesWritten: 2, blobsWritten: 3 }, '/out')).toContain('3 blobs written')
    expect(deconvertCompleteMessage({ ...base, filesWritten: 2, foldersWritten: 1, blobsWritten: 0 }, '/out')).toContain('2 documents, 1 folder written')
  })
})

const store = (over: Partial<DocumentStore> = {}): DocumentStore => ({
  id: 's1',
  name: 'Field',
  basePath: '/vault',
  mountType: 'obsidian',
  storeType: 'documents',
  includePatterns: ['*.md'],
  excludePatterns: ['.git', 'tmp'],
  enabled: false,
  lastScannedAt: null,
  scanStatus: 'idle',
  lastScanError: null,
  conversionStatus: 'idle',
  conversionError: null,
  fileCount: 0,
  chunkCount: 0,
  totalSizeBytes: 0,
  embeddedChunkCount: 0,
  createdAt: '',
  updatedAt: '',
  ...over,
})

describe('the delete question', () => {
  it('warns that a database store holds the only copy', () => {
    const q = deleteStoreQuestion('s1', [store({ mountType: 'database' })])
    expect(q).toContain('permanently removed')
    expect(q).toContain('destroys the only copy')
  })

  it('says a folder’s files are left alone otherwise', () => {
    expect(deleteStoreQuestion('s1', [store()])).toContain('original files on disk will not be affected')
    expect(deleteStoreQuestion('s1', [store()])).not.toContain('only copy')
  })
})

const form = (over: Partial<DocumentStoreForm> = {}): DocumentStoreForm => ({
  name: 'Field',
  mountType: 'obsidian',
  storeType: 'documents',
  basePath: '/vault',
  includePatterns: '*.md',
  excludePatterns: '.git, tmp',
  ...over,
})

describe('newStoreBody', () => {
  it('sends the path and parsed patterns of a folder store', () => {
    expect(newStoreBody(form({ excludePatterns: ' .git ,, tmp ,' }))).toEqual({
      name: 'Field',
      basePath: '/vault',
      mountType: 'obsidian',
      storeType: 'documents',
      includePatterns: ['*.md'],
      excludePatterns: ['.git', 'tmp'],
    })
  })

  it('omits blank patterns', () => {
    const body = newStoreBody(form({ includePatterns: '  ', excludePatterns: '' }))
    expect(body).not.toHaveProperty('includePatterns')
    expect(body).not.toHaveProperty('excludePatterns')
  })

  it('sends a database store no path and no patterns', () => {
    expect(newStoreBody(form({ mountType: 'database' }))).toEqual({
      name: 'Field',
      basePath: '',
      mountType: 'database',
      storeType: 'documents',
    })
  })
})

describe('storeChanges (#169)', () => {
  const unchanged = { ...form(), enabled: false }

  it('sends nothing for an untouched form, and only the name for a rename', () => {
    expect(storeChanges(store(), unchanged)).toEqual({})
    expect(storeChanges(store(), { ...unchanged, name: 'Field Notes' })).toEqual({ name: 'Field Notes' })
  })

  it('sends each other changed field', () => {
    expect(
      storeChanges(store(), { ...unchanged, mountType: 'filesystem', storeType: 'character', enabled: true, basePath: '/other' }),
    ).toEqual({ mountType: 'filesystem', storeType: 'character', enabled: true, basePath: '/other' })
  })

  it('sends changed patterns, an emptied field as an empty list', () => {
    expect(storeChanges(store(), { ...unchanged, excludePatterns: '' })).toEqual({ excludePatterns: [] })
    expect(storeChanges(store(), { ...unchanged, includePatterns: '*.txt' })).toEqual({ includePatterns: ['*.txt'] })
    expect(storeChanges(store(), { ...unchanged, excludePatterns: '.git, out' })).toEqual({ excludePatterns: ['.git', 'out'] })
    expect(storeChanges(store({ includePatterns: undefined as never }), { ...unchanged, includePatterns: '' })).toEqual({})
  })

  it('never sends a database store a path or patterns', () => {
    const db = store({ mountType: 'database', basePath: '' })
    expect(storeChanges(db, { ...unchanged, mountType: 'database', basePath: '/typed', includePatterns: '*.x' })).toEqual({})
    const nullPath = store({ mountType: 'database', basePath: null as never })
    expect(storeChanges(nullPath, { ...unchanged, mountType: 'database' })).toEqual({})
  })
})
