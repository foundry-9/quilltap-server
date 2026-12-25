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

import {
  readDiagramLinkSource,
  resolveRelativeStorePath,
  DIAGRAM_LINK_MAX_BYTES,
} from '@/lib/documents/diagram-link-source'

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

describe('resolveRelativeStorePath (#769)', () => {
  it.each([
    // [the document, the link, the store path it names]
    ['plans/launch.md', 'flow.mmd', 'plans/flow.mmd'],
    ['plans/launch.md', './flow.mmd', 'plans/flow.mmd'],
    ['plans/launch.md', '../diagrams/flow.svg', 'diagrams/flow.svg'],
    ['plans/q3/launch.md', '../../diagrams/flow.dot', 'diagrams/flow.dot'],
    ['plans/launch.md', 'parts/./deep/../flow.gv', 'plans/parts/flow.gv'],
    // A document at the store's root.
    ['launch.md', 'flow.mmd', 'flow.mmd'],
    ['launch.md', 'diagrams/flow.mmd', 'diagrams/flow.mmd'],
    // A space written the way a Markdown link writes it; a query or fragment is dropped.
    ['plans/launch.md', 'my%20diagrams/Big%20Flow.mmd', 'plans/my diagrams/Big Flow.mmd'],
    ['plans/launch.md', 'flow.mmd?raw=1#top', 'plans/flow.mmd'],
  ])('%s + %s → %s', (documentPath, target, expected) => {
    expect(resolveRelativeStorePath(documentPath, target)).toBe(expected)
  })

  it.each([
    // [the document, the link]
    ['plans/launch.md', '../../flow.mmd'],
    ['launch.md', '../flow.mmd'],
    ['plans/launch.md', '../../../etc/flow.svg'],
    // Climbing out and back in is still climbing out.
    ['plans/launch.md', '../../plans/flow.mmd'],
    // `..` written as escapes.
    ['launch.md', '%2e%2e/flow.mmd'],
    // A separator smuggled into one segment.
    ['plans/launch.md', '..%2F..%2Fflow.mmd'],
    ['plans/launch.md', '..%5C..%5Cflow.mmd'],
    // Not a relative path at all.
    ['plans/launch.md', '/diagrams/flow.mmd'],
    ['plans/launch.md', '%zz/flow.mmd'],
    ['plans/launch.md', ''],
    // A document path that itself climbs does not widen the reach.
    ['../launch.md', 'flow.mmd'],
  ])('refuses %s + %s', (documentPath, target) => {
    expect(resolveRelativeStorePath(documentPath, target)).toBeNull()
  })
})

describe('readDiagramLinkSource with a relative link (#769)', () => {
  const DOCUMENT = { scope: 'document_store' as const, mountPoint: 'store-1', filePath: 'plans/launch.md' }

  it("reads the file from the document's own store, through the qtap reader", async () => {
    mockResolve.mockResolvedValue({ relativePath: 'diagrams/flow.mmd' })
    mockReadDocument.mockResolvedValue({ content: 'flowchart TD\n  A --> B\n' })

    const answer = await readDiagramLinkSource('../diagrams/flow.mmd', DOCUMENT)

    expect(answer).toEqual({ ok: true, engine: 'mermaid', source: 'flowchart TD\n  A --> B\n' })
    expect(mockResolve).toHaveBeenCalledWith(
      expect.objectContaining({ characterIds: [] }),
      { scope: 'document_store', mountPoint: 'store-1', filePath: 'diagrams/flow.mmd' },
    )
    expect(mockReadDocument).toHaveBeenCalledWith({ relativePath: 'diagrams/flow.mmd' })
  })

  it('refuses a path that leaves the store without resolving or reading anything', async () => {
    await expect(readDiagramLinkSource('../../flow.mmd', DOCUMENT)).resolves.toMatchObject({
      ok: false,
      reason: 'outside-store',
    })
    expect(mockResolve).not.toHaveBeenCalled()
    expect(mockReadDocument).not.toHaveBeenCalled()
  })

  it('answers not-found when nothing is at the resolved path', async () => {
    mockResolve.mockRejectedValue(new Error('File not found'))
    await expect(readDiagramLinkSource('flow.dot', DOCUMENT)).resolves.toMatchObject({ ok: false, reason: 'not-found' })
  })

  it('refuses a relative link to a file that is no diagram', async () => {
    await expect(readDiagramLinkSource('../photos/cat.png', DOCUMENT)).resolves.toMatchObject({
      ok: false,
      reason: 'not-a-diagram-link',
    })
    expect(mockResolve).not.toHaveBeenCalled()
  })

  it('still reads a qtap:// link by its own address when a document is given', async () => {
    mockResolve.mockResolvedValue({ relativePath: 'flow.mmd' })
    mockReadDocument.mockResolvedValue({ content: 'flowchart LR\n' })

    await readDiagramLinkSource('qtap://Other/flow.mmd', DOCUMENT)

    expect(mockResolve).toHaveBeenCalledWith(
      expect.anything(),
      { scope: 'document_store', mountPoint: 'Other', filePath: 'flow.mmd' },
    )
  })
})
