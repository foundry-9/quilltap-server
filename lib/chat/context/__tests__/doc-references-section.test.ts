/**
 * What a turn does with the documents the operator pointed at.
 *
 * Three things are pinned here: which messages a seat is told about (the
 * human's lines since the seat last spoke, plus the one being sent), how an
 * address is resolved (as the operator, and skipped with a warning when it no
 * longer names anything), and the two deliveries — a trailing note for a seat
 * that holds `doc_read_file`, the document itself for one that does not.
 */

import {
  buildDocReferencesNote,
  buildTurnDocReferences,
  collectDocReferenceSources,
  resolveDocReference,
  DOC_REFERENCE_READ_TOOL,
  type DocReferenceRow,
} from '@/lib/chat/context/doc-references-section'
import { resolveDocEditPath, PathResolutionError } from '@/lib/doc-edit/path-resolver'
import { logger } from '@/lib/logger'
import { isFileClosedToCharacter } from '@/lib/tools/handlers/doc-edit/shared'

jest.mock('@/lib/doc-edit/path-resolver', () => {
  class PathResolutionError extends Error {
    constructor(message: string, public code: string) {
      super(message)
    }
  }
  return { resolveDocEditPath: jest.fn(), PathResolutionError }
})

// The gate itself is held by uploads-closed-to-characters.integration.test.ts.
jest.mock('@/lib/tools/handlers/doc-edit/shared', () => ({ isFileClosedToCharacter: jest.fn() }))

const mockResolve = resolveDocEditPath as jest.MockedFunction<typeof resolveDocEditPath>

const OPENING = '#[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md)'
const OUTLINE = '#[outline.md](qtap://Novel%20Drafts/outline.md)'

function row(overrides: Partial<DocReferenceRow>): DocReferenceRow {
  return { type: 'message', role: 'USER', id: 'm', content: '', participantId: 'user-seat', ...overrides }
}

function makeRepos(links: Record<string, Record<string, unknown> | null>) {
  return {
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async (_mountPointId: string, relativePath: string) =>
        relativePath in links ? links[relativePath] : null,
      ),
    },
  } as never
}

function link(relativePath: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `link:${relativePath}`,
    fileId: `file:${relativePath}`,
    relativePath,
    fileName: relativePath.slice(relativePath.lastIndexOf('/') + 1),
    originalFileName: null,
    allowCharacterRead: true,
    ...overrides,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isFileClosedToCharacter).mockResolvedValue(false)
  mockResolve.mockImplementation(async (_scope, relativePath, context) => {
    if (context.mountPoint !== 'Novel Drafts') {
      throw new PathResolutionError(`No such store: ${context.mountPoint}`, 'NOT_FOUND')
    }
    return {
      absolutePath: '',
      scope: 'document_store',
      mountPointId: 'mp-novel',
      mountPointName: 'Novel Drafts',
      mountType: 'database',
      basePath: '',
      relativePath,
    } as never
  })
})

describe('collectDocReferenceSources', () => {
  it('reads the message being sent', () => {
    const sources = collectDocReferenceSources({
      messages: [],
      respondingParticipantId: 'seat-a',
      isMultiCharacter: false,
      newUserContent: `Read ${OPENING} please`,
    })
    expect(sources).toEqual([
      {
        messageId: null,
        references: [{ uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' }],
      },
    ])
  })

  it('stops at the character\'s own previous reply in a single-character chat', () => {
    const sources = collectDocReferenceSources({
      messages: [
        row({ id: 'u1', content: OUTLINE }),
        row({ id: 'a1', role: 'ASSISTANT', participantId: 'seat-a', content: 'Noted.' }),
        row({ id: 'u2', content: 'And now?' }),
      ],
      respondingParticipantId: 'seat-a',
      isMultiCharacter: false,
    })
    expect(sources).toEqual([])
  })

  it('tells a chained speaker about the message another character already answered', () => {
    const messages = [
      row({ id: 'b0', role: 'ASSISTANT', participantId: 'seat-b', content: 'Earlier.' }),
      row({ id: 'u1', content: `Both of you: ${OPENING}` }),
      row({ id: 'a1', role: 'ASSISTANT', participantId: 'seat-a', content: 'I have read it.' }),
    ]
    const forB = collectDocReferenceSources({ messages, respondingParticipantId: 'seat-b', isMultiCharacter: true })
    expect(forB.map((s) => s.messageId)).toEqual(['u1'])

    // Seat A has answered it; it is not told again.
    const forA = collectDocReferenceSources({ messages, respondingParticipantId: 'seat-a', isMultiCharacter: true })
    expect(forA).toEqual([])
  })

  it('ignores Staff lines, as speakers and as the seat\'s own reply', () => {
    const sources = collectDocReferenceSources({
      messages: [
        row({ id: 'u1', content: OPENING }),
        // A Librarian announcement is ASSISTANT-role, and must not end the walk.
        row({ id: 's1', role: 'ASSISTANT', systemSender: 'librarian', participantId: null, content: OUTLINE }),
        // A Staff whisper carrying a reference is not the operator pointing.
        row({ id: 's2', role: 'USER', systemSender: 'host', content: OUTLINE }),
      ],
      respondingParticipantId: 'seat-a',
      isMultiCharacter: false,
    })
    expect(sources.map((s) => s.messageId)).toEqual(['u1'])
    expect(sources[0].references).toHaveLength(1)
  })

  it('orders history first and the new message last, one entry per address', () => {
    const sources = collectDocReferenceSources({
      messages: [row({ id: 'u1', content: OPENING }), row({ id: 'u2', content: OUTLINE })],
      respondingParticipantId: 'seat-a',
      isMultiCharacter: true,
      newUserContent: `${OPENING} again, and nothing new`,
    })
    expect(sources.map((s) => s.messageId)).toEqual(['u1', 'u2'])
  })

  it('hides what was posted before a seat without history access joined', () => {
    const sources = collectDocReferenceSources({
      messages: [
        row({ id: 'u1', content: OPENING, createdAt: '2026-11-01T10:00:00.000Z' }),
        row({ id: 'u2', content: OUTLINE, createdAt: '2026-11-01T12:00:00.000Z' }),
      ],
      respondingParticipantId: 'seat-c',
      isMultiCharacter: true,
      historyCutoff: '2026-11-01T11:00:00.000Z',
    })
    expect(sources.map((s) => s.messageId)).toEqual(['u2'])
  })

  it('looks back only so far for a seat that has never spoken', () => {
    const messages = [
      row({ id: 'old', content: OPENING }),
      ...Array.from({ length: 5 }, (_, i) => row({ id: `u${i}`, content: 'chatter' })),
    ]
    expect(
      collectDocReferenceSources({ messages, respondingParticipantId: 'seat-a', isMultiCharacter: true, lookback: 3 }),
    ).toEqual([])
  })
})

describe('resolveDocReference', () => {
  it('resolves as the operator, through the path resolver', async () => {
    const repos = makeRepos({ 'scenes/01-opening.md': link('scenes/01-opening.md') })
    const found = await resolveDocReference(
      { uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' },
      { repos, projectId: 'proj-1' },
    )
    expect(mockResolve).toHaveBeenCalledWith('document_store', 'scenes/01-opening.md', {
      mountPoint: 'Novel Drafts',
      projectId: 'proj-1',
      operatorOverride: true,
    })
    expect(found).toMatchObject({
      mountPointId: 'mp-novel',
      mountPointName: 'Novel Drafts',
      relativePath: 'scenes/01-opening.md',
      linkId: 'link:scenes/01-opening.md',
      characterReadable: true,
    })
  })

  it('answers null when the file is no longer in the store', async () => {
    const found = await resolveDocReference(
      { uri: 'qtap://Novel%20Drafts/gone.md', displayName: 'gone.md' },
      { repos: makeRepos({}) },
    )
    expect(found).toBeNull()
  })

  it.each(['qtap://self/metadata.json', 'qtap://project/notes.md', 'qtap://general/notes.md', 'qtap://Novel%20Drafts/'])(
    'answers null for %s, which is not a document in a named store',
    async (uri) => {
      expect(await resolveDocReference({ uri, displayName: 'x' }, { repos: makeRepos({}) })).toBeNull()
      expect(mockResolve).not.toHaveBeenCalled()
    },
  )

  it('reports a document marked character_read: false', async () => {
    const repos = makeRepos({ 'secret.md': link('secret.md', { allowCharacterRead: false }) })
    const found = await resolveDocReference({ uri: 'qtap://Novel%20Drafts/secret.md', displayName: 'secret.md' }, { repos })
    expect(found?.characterReadable).toBe(false)
  })

  it('reports a document the gate says is closed on disk, though its index entry is open', async () => {
    jest.mocked(isFileClosedToCharacter).mockResolvedValue(true)
    const repos = makeRepos({ 'secret.md': link('secret.md') })
    const found = await resolveDocReference({ uri: 'qtap://Novel%20Drafts/secret.md', displayName: 'secret.md' }, { repos })
    expect(found?.characterReadable).toBe(false)
  })
})

describe('buildDocReferencesNote', () => {
  it('names the address and the tool, and inlines nothing', () => {
    const note = buildDocReferencesNote(
      [{ uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' }],
      'Charlie',
    )
    expect(note).toContain('[Note from the Salon — not spoken by any character]')
    expect(note).toContain('Charlie pointed you at a document')
    expect(note).toContain(DOC_REFERENCE_READ_TOOL)
    expect(note).toContain('- scenes/01-opening.md — qtap://Novel%20Drafts/scenes/01-opening.md')
  })

  it('speaks of several documents in the plural', () => {
    const note = buildDocReferencesNote(
      [
        { uri: 'qtap://S/a.md', displayName: 'a.md' },
        { uri: 'qtap://S/b.md', displayName: 'b.md' },
      ],
      'Charlie',
    )
    expect(note).toContain('these documents')
    expect(note.split('\n').filter((line) => line.startsWith('- '))).toHaveLength(2)
  })

  it('is empty for no references', () => {
    expect(buildDocReferencesNote([], 'Charlie')).toBe('')
  })
})

describe('buildTurnDocReferences', () => {
  const sources = [
    {
      messageId: null,
      references: [
        { uri: 'qtap://Novel%20Drafts/scenes/01-opening.md', displayName: 'scenes/01-opening.md' },
        { uri: 'qtap://Novel%20Drafts/gone.md', displayName: 'gone.md' },
      ],
    },
    { messageId: 'u1', references: [{ uri: 'qtap://Novel%20Drafts/outline.md', displayName: 'outline.md' }] },
  ]
  const base = { operatorName: 'Charlie', chatId: 'chat-1', projectId: null, participantId: 'seat-a' }

  it('gives a seat that holds the read tool a trailing note and nothing to attach', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    const repos = makeRepos({
      'scenes/01-opening.md': link('scenes/01-opening.md'),
      'outline.md': link('outline.md'),
    })
    const result = await buildTurnDocReferences({ ...base, sources, docReadOffered: true, repos })

    expect(result.toAttach).toEqual([])
    expect(result.section).toContain('qtap://Novel%20Drafts/scenes/01-opening.md')
    expect(result.section).toContain('qtap://Novel%20Drafts/outline.md')
    // The deleted document is skipped, with a warning.
    expect(result.section).not.toContain('gone.md')
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[DocRefs]'),
      expect.objectContaining({ uri: 'qtap://Novel%20Drafts/gone.md' }),
    )
    warn.mockRestore()
  })

  it('gives a seat without the tool the documents to attach and no section', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    const repos = makeRepos({
      'scenes/01-opening.md': link('scenes/01-opening.md'),
      'outline.md': link('outline.md'),
    })
    const result = await buildTurnDocReferences({ ...base, sources, docReadOffered: false, repos })

    expect(result.section).toBe('')
    expect(result.toAttach.map((entry) => [entry.messageId, entry.reference.linkId])).toEqual([
      [null, 'link:scenes/01-opening.md'],
      ['u1', 'link:outline.md'],
    ])
    warn.mockRestore()
  })

  it('does not hand over a document marked character_read: false', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    const repos = makeRepos({
      'scenes/01-opening.md': link('scenes/01-opening.md', { allowCharacterRead: false }),
      'outline.md': link('outline.md'),
    })
    const result = await buildTurnDocReferences({ ...base, sources, docReadOffered: false, repos })

    expect(result.toAttach.map((entry) => entry.reference.linkId)).toEqual(['link:outline.md'])
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('character_read: false'),
      expect.objectContaining({ relativePath: 'scenes/01-opening.md' }),
    )
    warn.mockRestore()
  })

  it('still names a character_read: false document to a seat with the tool — the tool is the gate', async () => {
    const repos = makeRepos({ 'outline.md': link('outline.md', { allowCharacterRead: false }) })
    const result = await buildTurnDocReferences({
      ...base,
      sources: [sources[1]],
      docReadOffered: true,
      repos,
    })
    expect(result.section).toContain('qtap://Novel%20Drafts/outline.md')
  })

  it('skips a reference whose store is gone, without failing the turn', async () => {
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {})
    const result = await buildTurnDocReferences({
      ...base,
      sources: [{ messageId: null, references: [{ uri: 'qtap://Renamed%20Store/a.md', displayName: 'a.md' }] }],
      docReadOffered: true,
      repos: makeRepos({ 'a.md': link('a.md') }),
    })
    expect(result).toEqual({ section: '', toAttach: [] })
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('is empty-is-absent: no references, no section, no lookups', async () => {
    const repos = makeRepos({})
    const result = await buildTurnDocReferences({ ...base, sources: [], docReadOffered: true, repos })
    expect(result).toEqual({ section: '', toAttach: [] })
    expect(mockResolve).not.toHaveBeenCalled()
  })
})
