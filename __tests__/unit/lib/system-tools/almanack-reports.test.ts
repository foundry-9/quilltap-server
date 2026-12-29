/**
 * The saved Almanacks are links, not `files` rows (refactor 4.17 Phase 8
 * part 2). Filing a report returns its link id and writes no row; the list
 * is the links in Quilltap Uploads whose meta says "system document" (a
 * report saved before part 2 has that meta from the 4.18 backfill, so it is
 * listed the same way); get reads the link's bytes; delete goes through
 * `deleteStoredFile`, which also takes the old report's row.
 */

jest.mock('@/lib/file-storage/user-uploads-bridge', () => ({
  getUserUploadsStore: jest.fn(async () => ({ mountPointId: 'uploads', mountPointName: 'Quilltap Uploads' })),
  writeUserUploadToMountStore: jest.fn(),
}))
jest.mock('@/lib/files/stored-file-ref', () => ({
  readStoredFileBytes: jest.fn(),
}))
jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}))
jest.mock('@/lib/tools/almanack', () => ({
  generateAndSaveAlmanack: jest.fn(),
}))

import {
  handleCapabilitiesReportDelete,
  handleCapabilitiesReportGenerate,
  handleCapabilitiesReportGet,
  handleCapabilitiesReportList,
} from '@/lib/system-tools/almanack-reports'
import { readStoredFileBytes } from '@/lib/files/stored-file-ref'
import { deleteStoredFile } from '@/lib/files/delete-stored-file'
import { generateAndSaveAlmanack } from '@/lib/tools/almanack'
import { FileOpError } from '@/lib/mount-index/file-op-error'

const link = (id: string, fileName: string, createdAt: string, mountPointId = 'uploads') => ({
  id,
  mountPointId,
  relativePath: `diagnostics/${fileName}`,
  fileName,
  originalFileName: null,
  createdAt,
  fileSizeBytes: 120,
  description: null,
})
const meta = (linkId: string, category = 'DOCUMENT', source = 'SYSTEM') => ({ linkId, category, source, tags: [] })

const links = new Map([
  // A report filed after part 2: a link and its meta, no row.
  ['link-new', link('link-new', 'almanack-2026-12-12.md', '2026-12-12T10:00:00.000Z')],
  // A report filed before part 2: its row is still there, and the backfill
  // gave its link the same meta.
  ['link-old', link('link-old', 'almanack-2026-11-01.md', '2026-11-01T10:00:00.000Z')],
  // An upload in Uploads: not a report.
  ['link-upload', link('link-upload', 'notes.md', '2026-12-01T10:00:00.000Z')],
])

const repos = {
  files: {
    findByCategory: jest.fn(),
    create: jest.fn(),
    delete: jest.fn(),
  },
  docMountLinkMeta: {
    findInMountPoints: jest.fn(async () => [
      { mountPointId: 'uploads', meta: meta('link-new') },
      { mountPointId: 'uploads', meta: meta('link-old') },
      { mountPointId: 'uploads', meta: meta('link-upload', 'DOCUMENT', 'UPLOADED') },
    ]),
    findByLinkIds: jest.fn(async (ids: string[]) => new Map(ids.map((id) => [id, meta(id)]))),
  },
  docMountFileLinks: {
    findByIdsWithContent: jest.fn(async (ids: string[]) => ids.map((id) => links.get(id)).filter(Boolean)),
  },
}

const context = { user: { id: 'user-1' }, repos } as never
const getReq = (query: string) => ({ url: `http://localhost/api/v1/system/tools?${query}` }) as never
const postReq = (body: unknown) => ({ json: async () => body, text: async () => JSON.stringify(body) }) as never

beforeEach(() => {
  jest.clearAllMocks()
})

describe('Almanack reports on links (refactor 4.17 Phase 8 part 2)', () => {
  it.each([
    ['a 409 and the reason when Uploads refuses it (L342)', new FileOpError('The document store "Quilltap Uploads" is in a folder.', 'CONFLICT'), 409, /is in a folder/],
    ['a 500 for any other failure', new Error('disk I/O error'), 500, /^Failed to generate report$/],
  ])('answers a report that could not be saved with %s', async (_what, thrown, status, error) => {
    jest.mocked(generateAndSaveAlmanack).mockRejectedValueOnce(thrown)
    const res = await handleCapabilitiesReportGenerate(postReq({}), context)
    expect({ status: res.status, error: (await res.json()).error }).toEqual({ status, error: expect.stringMatching(error) })
  })

  it('files a new report as its link: the id is the link id and no row is written', async () => {
    jest.mocked(generateAndSaveAlmanack).mockImplementation(async (_userId, options) => {
      const reportId = await options.persist({ filename: 'a.md', storageKey: 'k', mountLinkId: 'link-new', size: 1, content: 'x' })
      return { reportId, filename: 'a.md', storageKey: 'k', size: 1, content: 'x' }
    })

    const res = await handleCapabilitiesReportGenerate(postReq({}), context)
    const body = await res.json()

    expect(body.reportId).toBe('link-new')
    expect(repos.files.create).not.toHaveBeenCalled()
  })

  it('lists the system documents in Quilltap Uploads, newest first, by link id, reading no rows', async () => {
    const res = await handleCapabilitiesReportList(getReq('action=capabilities-report-list'), context)
    const body = await res.json()

    expect(repos.docMountLinkMeta.findInMountPoints).toHaveBeenCalledWith(['uploads'])
    expect(body.reports.map((r: { id: string }) => r.id)).toEqual(['link-new', 'link-old'])
    expect(body.reports[0]).toEqual(expect.objectContaining({
      filename: 'almanack-2026-12-12.md',
      createdAt: '2026-12-12T10:00:00.000Z',
      size: 120,
    }))
    expect(repos.files.findByCategory).not.toHaveBeenCalled()
  })

  it('serves a report\'s bytes from its link', async () => {
    jest.mocked(readStoredFileBytes).mockResolvedValue({ bytes: Buffer.from('# The Almanack\n') } as never)

    const res = await handleCapabilitiesReportGet(getReq('action=capabilities-report-get&reportId=link-old'), context)
    const body = await res.json()

    expect(body).toEqual(expect.objectContaining({ reportId: 'link-old', filename: 'almanack-2026-11-01.md', content: '# The Almanack\n' }))
    expect(readStoredFileBytes).toHaveBeenCalledWith(expect.objectContaining({ id: 'link-old' }))
  })

  it('does not serve a file that is not a saved report', async () => {
    const res = await handleCapabilitiesReportGet(getReq('action=capabilities-report-get&reportId=link-upload'), context)
    expect(res.status).toBe(404)
    expect(readStoredFileBytes).not.toHaveBeenCalled()
  })

  it.each(['link-new', 'link-old'])('deletes report %s through the stored-file door', async (reportId) => {
    jest.mocked(deleteStoredFile).mockResolvedValue({ status: 'deleted', linkId: reportId, mountPointId: 'uploads', relativePath: 'x', dissociated: true })

    const res = await handleCapabilitiesReportDelete(postReq({ reportId }), context)

    expect(res.status).toBe(200)
    expect(deleteStoredFile).toHaveBeenCalledWith(reportId, { dissociate: true, watchRemoval: expect.any(Function) }, repos)
    expect(repos.files.delete).not.toHaveBeenCalled()
  })

  it('answers 404 for a report that is not there', async () => {
    const res = await handleCapabilitiesReportDelete(postReq({ reportId: 'nope' }), context)
    expect(res.status).toBe(404)
    expect(deleteStoredFile).not.toHaveBeenCalled()
  })
})
