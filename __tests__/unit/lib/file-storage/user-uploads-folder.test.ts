/**
 * Where a project-less file lands in Quilltap Uploads (refactor 4.17 Phase 8
 * part 2): under its `subfolder` (`uploads/`, `images/`, `imported/`…), or,
 * given a `folder`, under that folder, so the folder a file was filed under
 * lives on its link's path now that no `files` row records it. The folder is
 * a store path made safe as the project bridge makes one (`safeStoreFolder`).
 */

jest.unmock('@/lib/file-storage/user-uploads-bridge')

import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'
import { writeStoreBlob } from '@/lib/file-storage/store-blob'

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/file-storage/store-blob', () => ({
  writeStoreBlob: jest.fn(),
  resolveInstanceStore: jest.fn(async () => ({ mountPointId: 'mp-uploads' })),
}))
jest.mock('@/lib/instance-settings', () => ({ getUserUploadsMountPointId: jest.fn() }))

const input = (extra: Record<string, unknown> = {}) => ({
  filename: 'notes.md',
  content: Buffer.from('# Notes'),
  contentType: 'text/markdown',
  subfolder: 'uploads' as const,
  ...extra,
})

const writtenPath = () => (jest.mocked(writeStoreBlob).mock.calls.at(-1)![0] as { relativePath: string }).relativePath

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(writeStoreBlob).mockResolvedValue({ linkId: 'link-1' } as never)
})

describe('writeUserUploadToMountStore — the folder a file lands in', () => {
  it('files under its subfolder when no folder is named (or the root)', async () => {
    await writeUserUploadToMountStore(input())
    expect(writtenPath()).toBe('uploads/notes.md')
    await writeUserUploadToMountStore(input({ folder: '/' }))
    expect(writtenPath()).toBe('uploads/notes.md')
  })

  it('files under the named folder, from the Uploads root', async () => {
    await writeUserUploadToMountStore(input({ folder: '/Letters/2026/' }))
    expect(writtenPath()).toBe('Letters/2026/notes.md')
    await writeUserUploadToMountStore(input({ subfolder: 'imported', folder: 'imported/story-backgrounds' }))
    expect(writtenPath()).toBe('imported/story-backgrounds/notes.md')
  })

  it('asks for a plain SVG to be kept as a document (#1014)', async () => {
    await writeUserUploadToMountStore(input({ filename: 'map.svg' }))
    expect(writeStoreBlob).toHaveBeenCalledWith(expect.objectContaining({ svgAsDocument: true }))
  })

  it('makes the folder\'s names safe and refuses traversal', async () => {
    await writeUserUploadToMountStore(input({ folder: '/Odd:Name/' }))
    expect(writtenPath()).toBe('Odd_Name/notes.md')
    await expect(writeUserUploadToMountStore(input({ folder: '../outside/' }))).rejects.toThrow(/traversal/i)
  })
})
