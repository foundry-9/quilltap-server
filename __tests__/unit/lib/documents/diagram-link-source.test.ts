/**
 * The source of a diagram file a Markdown image links to (#768). A `qtap://`
 * target is resolved and read as the operator; an `http(s)` URL is fetched on
 * the server through the real `safeFetch`, which refuses a private address
 * before any connection is made. Anything that is not a diagram file's
 * address is refused without a read.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

const mockResolve = jest.fn()
jest.mock('@/lib/documents/operator-doc-actions', () => ({
  STANDALONE_ACCESS_CONTEXT: { projectId: undefined, characterIds: [] },
  resolveOperatorDocPath: (...args: unknown[]) => mockResolve(...args),
}))

const mockReadDocument = jest.fn()
jest.mock('@/lib/documents/core', () => ({
  readDocument: (...args: unknown[]) => mockReadDocument(...args),
}))

import { readDiagramLinkSource, DIAGRAM_LINK_MAX_BYTES } from '@/lib/documents/diagram-link-source'

beforeEach(() => {
  jest.clearAllMocks()
})

describe('readDiagramLinkSource', () => {
  it('reads a qtap:// diagram as the operator', async () => {
    mockResolve.mockResolvedValue({ relativePath: 'diagrams/flow.mmd' })
    mockReadDocument.mockResolvedValue({ content: 'flowchart TD\n  A --> B\n' })

    const answer = await readDiagramLinkSource('qtap://Kitchen%20Notes/diagrams/flow.mmd')

    expect(answer).toEqual({ ok: true, engine: 'mermaid', source: 'flowchart TD\n  A --> B\n' })
    expect(mockResolve).toHaveBeenCalledWith(
      expect.objectContaining({ characterIds: [] }),
      { scope: 'document_store', filePath: 'diagrams/flow.mmd', mountPoint: 'Kitchen Notes' },
    )
  })

  it('answers not-found when the qtap:// target cannot be read', async () => {
    mockResolve.mockRejectedValue(new Error('No such store'))
    await expect(readDiagramLinkSource('qtap://Nowhere/flow.dot')).resolves.toMatchObject({ ok: false, reason: 'not-found' })
  })

  it('refuses a qtap:// diagram larger than the cap', async () => {
    mockResolve.mockResolvedValue({ relativePath: 'big.svg' })
    mockReadDocument.mockResolvedValue({ content: 'x'.repeat(DIAGRAM_LINK_MAX_BYTES + 1) })
    await expect(readDiagramLinkSource('qtap://Notes/big.svg')).resolves.toMatchObject({ ok: false, reason: 'too-large' })
  })

  it.each([
    'qtap://Notes/notes.md',
    'https://example.com/photo.png',
    'ftp://example.com/flow.mmd',
    '../diagrams/flow.mmd',
  ])('refuses %s, which is no diagram link, without reading anything', async (href) => {
    await expect(readDiagramLinkSource(href)).resolves.toMatchObject({ ok: false, reason: 'not-a-diagram-link' })
    expect(mockResolve).not.toHaveBeenCalled()
  })

  it.each(['http://127.0.0.1/flow.mmd', 'http://10.0.0.5/graph.dot', 'http://[::1]/logo.svg'])(
    'refuses a private address through safeFetch: %s',
    async (href) => {
      await expect(readDiagramLinkSource(href)).resolves.toMatchObject({ ok: false, reason: 'fetch-failed' })
    },
  )
})
