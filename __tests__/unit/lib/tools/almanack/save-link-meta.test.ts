/**
 * Filing an Almanack writes the report's link meta beside its link (refactor
 * 4.17 Phase 7): a system document, untagged, for no one in particular. Since
 * Phase 8 part 2 that meta is the report's only record (no `files` row), and
 * what the report list finds it by.
 *
 * Every collector is collapsed to its fallback (the `collect` wrapper is
 * mocked to answer the fallback without running the collector) and the
 * renderer answers a fixed page, so the test reaches the Uploads write
 * directly. The Uploads bridge is the global mock from jest.setup.ts.
 */

import { generateAndSaveAlmanack } from '@/lib/tools/almanack'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'

jest.mock('@/lib/tools/almanack/db', () => ({
  collect: jest.fn(async (_name: string, fallback: unknown) => fallback),
}))
jest.mock('@/lib/tools/almanack/render', () => ({
  renderAlmanackMarkdown: jest.fn(() => '# The Almanack\n'),
}))
jest.mock('@/lib/tools/almanack/phase2-machinery', () => ({
  ...jest.requireActual('@/lib/tools/almanack/phase2-machinery'),
  collectApiKeyTypes: jest.fn(() => []),
}))

beforeEach(() => {
  jest.clearAllMocks()
})

describe('generateAndSaveAlmanack — link meta beside the link (refactor 4.17 Phase 7)', () => {
  it('writes the report as a SYSTEM document with no tags and no subjects', async () => {
    const persist = jest.fn(async () => 'report-link')

    const result = await generateAndSaveAlmanack('user-1', { persist })

    expect(result.reportId).toBe('report-link')
    expect(writeUserUploadToMountStore).toHaveBeenCalledTimes(1)
    const input = jest.mocked(writeUserUploadToMountStore).mock.calls[0][0] as {
      subfolder?: string
      meta?: Record<string, unknown>
      subjects?: string[]
    }
    expect(input.subfolder).toBe('diagnostics')
    expect(input.meta).toEqual(expect.objectContaining({ category: 'DOCUMENT', source: 'SYSTEM', tags: [] }))
    expect(input.subjects ?? []).toEqual([])
  })
})
