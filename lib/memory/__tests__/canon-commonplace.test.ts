/**
 * Commonplace canon feedback (memory-consolidation-and-tiers.md §C6): the
 * digest mirror files and their place in the extractor's canon block.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/characters/vault/readers', () => ({
  readVaultFile: jest.fn(),
}))

import { readVaultFile } from '@/lib/characters/vault/readers'
import {
  loadCanonForObserverAboutSubject,
  loadCanonForSelfWithCommonplace,
  renderOtherCanonBlock,
  renderSelfCanonBlock,
  CANON_BLOCK_TOKEN_CAP,
  NO_CANON_FALLBACK,
} from '../cheap-llm-tasks/canon'
import {
  commonplaceFileToCanonText,
  commonplacePathsFor,
  locateCommonplaceFile,
  readdressCommonplaceFile,
  renderCommonplaceFile,
  COMMONPLACE_FILE_TOKEN_BUDGET,
} from '../commonplace-file'
import { defineFence } from '../../../__tests__/helpers/fence'
import { characterIdsFromMemoryWrites } from '../maintenance/triggers'
import { estimateTokens } from '@/lib/tokens/token-counter'

const mockRead = readVaultFile as jest.MockedFunction<typeof readVaultFile>

const LAURA = { id: 'laura-1', name: 'Laura', identity: 'A cartographer.', description: null }
const OBSERVER = { characterId: 'friday-1', mountPointId: 'mp-1' }

function digestFile(subjectId: string, lines: string[]): string {
  return renderCommonplaceFile({
    subjectCharacterId: subjectId,
    subjectName: 'Laura',
    isSelf: false,
    digests: lines.map((content, i) => ({ content, kind: 'semantic', occurredAt: null, reinforcedImportance: 1 - i * 0.01 })),
    updatedAt: '2026-10-08T00:00:00.000Z',
  }).content
}

beforeEach(() => {
  mockRead.mockReset()
})

defineFence({
  name: 'a Commonplace path made from a name',
  door: '`locateCommonplaceFile`, which goes by whom the file says it is about',
  roots: ['lib', 'server'],
  sees: ['lib/memory/commonplace-file.ts', 'lib/memory/cheap-llm-tasks/canon.ts', 'lib/file-storage/commonplace-digest-vault-bridge.ts'],
  find: [/\bcommonplacePathsFor\(/, /\$\{COMMONPLACE_FOLDER/, /['"`]Commonplace\//],
  allowed: { 'lib/memory/commonplace-file.ts': 'the door itself, which tries the paths in order' },
  catches: [
    "const path = commonplacePathsFor(subject)[0]",
    'const path = `${COMMONPLACE_FOLDER}/${name}.md`',
    "await readVaultFile(mount, 'Commonplace/Self.md')",
  ],
  passes: ['await ensureFolderPath(mount, COMMONPLACE_FOLDER)', 'const { own } = await locateCommonplaceFile(subject, read)'],
})

describe('commonplace file paths and rendering', () => {
  it('maps subjects to Commonplace/<name>.md and the self bucket to Commonplace/Self.md', () => {
    expect(commonplacePathsFor('self')).toEqual(['Commonplace/Self.md'])
    expect(commonplacePathsFor({ id: 'laura-1', name: 'Laura' })[0]).toBe('Commonplace/Laura.md')
    expect(commonplacePathsFor({ id: 'abcdef12-0000', name: 'Laura' })).toEqual([
      'Commonplace/Laura.md', 'Commonplace/Laura (abcdef12).md', 'Commonplace/Laura (abcdef12-0000).md',
    ])
    expect(commonplacePathsFor({ id: 'abcdef12-0000', name: 'Self' })).toEqual([
      'Commonplace/Self (abcdef12).md', 'Commonplace/Self (abcdef12-0000).md',
    ])
  })

  it('finds a subject\'s file by whom it says it is about', async () => {
    const files: Record<string, string> = { 'Commonplace/Laura.md': digestFile('someone-else', ['x']) }
    const read = async (path: string) => files[path] ?? null
    const laura = { id: 'abcdef12-0000', name: 'Laura' }
    const withId = 'Commonplace/Laura (abcdef12).md'
    expect(await locateCommonplaceFile(laura, read)).toEqual({ own: null, writeTo: withId })
    files[withId] = digestFile(laura.id, ['y'])
    expect(await locateCommonplaceFile(laura, read)).toMatchObject({ own: { path: withId }, writeTo: withId })
    // It stays where it is when the plain name comes free.
    delete files['Commonplace/Laura.md']
    expect(await locateCommonplaceFile(laura, read)).toMatchObject({ own: { path: withId }, writeTo: withId })
    // Every path taken by others: nowhere to write.
    for (const path of commonplacePathsFor(laura)) files[path] = digestFile('someone-else', ['x'])
    expect(await locateCommonplaceFile(laura, read)).toEqual({ own: null, writeTo: null })
  })

  it('readdresses a mirror to its subject\'s new id, and leaves everything else alone', () => {
    const newIdOf = (id: string) => (id === 'laura-1' ? 'laura-2' : undefined)
    const file = digestFile('laura-1', ['subjectCharacterId: "laura-1"'])
    const moved = readdressCommonplaceFile('Commonplace/Laura.md', file, newIdOf)
    expect(moved).toBe(file.replace('subjectCharacterId: "laura-1"', 'subjectCharacterId: "laura-2"'))
    expect(readdressCommonplaceFile('Others/Laura.md', file, newIdOf)).toBe(file)
    expect(readdressCommonplaceFile('Commonplace/Laura.md', file, () => undefined)).toBe(file)
    expect(readdressCommonplaceFile('Commonplace/Laura.md', 'subjectCharacterId: "laura-1"', newIdOf)).toBe('subjectCharacterId: "laura-1"')
  })

  it('renders frontmatter, highest importance first, and episode dates', () => {
    const { content } = renderCommonplaceFile({
      subjectCharacterId: 'laura-1',
      subjectName: 'Laura',
      isSelf: false,
      digests: [
        { content: 'Minor note.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.3 },
        { content: 'Visited the lighthouse.', kind: 'episodic', occurredAt: '2026-07-14T09:00:00.000Z', reinforcedImportance: 0.9 },
      ],
      updatedAt: '2026-10-08T00:00:00.000Z',
    })
    expect(content).toContain('type: commonplace-digest')
    expect(content).toContain('subjectCharacterId: "laura-1"')
    expect(content).toContain('updatedAt: "2026-10-08T00:00:00.000Z"')
    expect(content.indexOf('[2026-07-14] Visited the lighthouse.')).toBeLessThan(content.indexOf('Minor note.'))
  })

  it('stops before the body passes the token budget', () => {
    const long = 'x'.repeat(400)
    const result = renderCommonplaceFile({
      subjectCharacterId: 's',
      subjectName: 'S',
      isSelf: true,
      digests: Array.from({ length: 100 }, () => ({ content: long, kind: 'semantic' as const, occurredAt: null, reinforcedImportance: 0.5 })),
      updatedAt: '2026-10-08T00:00:00.000Z',
    })
    expect(result.entriesDropped).toBeGreaterThan(0)
    const body = commonplaceFileToCanonText(result.content) ?? ''
    expect(estimateTokens(body)).toBeLessThanOrEqual(COMMONPLACE_FILE_TOKEN_BUDGET)
  })

  it('reads a file back as canon text without frontmatter or heading', () => {
    expect(commonplaceFileToCanonText(digestFile('laura-1', ['Laura keeps the charts.']))).toBe('- Laura keeps the charts.')
    expect(commonplaceFileToCanonText(null)).toBeNull()
  })
})

describe('OTHER canon order: hand-written first, then the Commonplace digest', () => {
  it('reads Others/<name>.md, then Commonplace/<name>.md, and renders them in that order', async () => {
    mockRead.mockImplementation(async (_mp, path) => {
      if (path === 'Others/Laura.md') return 'Laura is my oldest friend.'
      if (path === 'Commonplace/Laura.md') return digestFile('laura-1', ['Laura prefers tea now.'])
      return null
    })
    const canon = await loadCanonForObserverAboutSubject(OBSERVER, LAURA)
    expect(mockRead.mock.calls.map((c) => c[1])).toEqual(['Others/Laura.md', 'Commonplace/Laura.md'])
    const block = renderOtherCanonBlock(canon)
    expect(block).toBe(
      'ALREADY ESTABLISHED about Laura\nLaura is my oldest friend.\n[FROM THE COMMONPLACE BOOK]\n- Laura prefers tea now.',
    )
  })

  it('puts the digest after the identity fallback when there is no hand-written note', async () => {
    mockRead.mockImplementation(async (_mp, path) =>
      path === 'Commonplace/Laura.md' ? digestFile('laura-1', ['Laura prefers tea now.']) : null,
    )
    const block = renderOtherCanonBlock(await loadCanonForObserverAboutSubject(OBSERVER, LAURA))
    expect(block.indexOf('[IDENTITY] A cartographer.')).toBeLessThan(block.indexOf('[FROM THE COMMONPLACE BOOK]'))
  })

  it('lets the digest stand alone instead of the no-canon fallback', async () => {
    mockRead.mockImplementation(async (_mp, path) =>
      path === 'Commonplace/Laura.md' ? digestFile('laura-1', ['Laura prefers tea now.']) : null,
    )
    const block = renderOtherCanonBlock(
      await loadCanonForObserverAboutSubject(OBSERVER, { ...LAURA, identity: null }),
    )
    expect(block).not.toContain(NO_CANON_FALLBACK)
    expect(block).toContain('- Laura prefers tea now.')
  })

  it('renders byte-for-byte as before when there is no digest file', async () => {
    mockRead.mockResolvedValue(null)
    const canon = await loadCanonForObserverAboutSubject(OBSERVER, LAURA)
    expect(canon.commonplace).toBeUndefined()
    expect(renderOtherCanonBlock(canon)).toBe('ALREADY ESTABLISHED about Laura\n[IDENTITY] A cartographer.')
  })

  it('skips the digest when asked (the consolidation call)', async () => {
    mockRead.mockResolvedValue(null)
    await loadCanonForObserverAboutSubject(OBSERVER, LAURA, { includeCommonplace: false })
    expect(mockRead.mock.calls.map((c) => c[1])).toEqual(['Others/Laura.md'])
  })

  it('caps the combined block by trimming the digest, never the hand-written note', async () => {
    const hand = 'h'.repeat(6000)
    const lines = Array.from({ length: 200 }, (_, i) => `Fact number ${i} about Laura and the charts she keeps.`)
    mockRead.mockImplementation(async (_mp, path) => {
      if (path === 'Others/Laura.md') return hand
      if (path === 'Commonplace/Laura.md') return `---\ntype: commonplace-digest\nsubjectCharacterId: laura-1\n---\n# Laura\n\n${lines.map((l) => `- ${l}`).join('\n')}\n`
      return null
    })
    const block = renderOtherCanonBlock(await loadCanonForObserverAboutSubject(OBSERVER, LAURA))
    expect(block).toContain(hand)
    expect(estimateTokens(block)).toBeLessThanOrEqual(CANON_BLOCK_TOKEN_CAP + 5)
    expect(block).toContain('Fact number 0')
    expect(block).not.toContain('Fact number 199')
  })
})

describe('SELF canon: card fields, then Commonplace/Self.md', () => {
  it('appends the self digest after the card fields', async () => {
    mockRead.mockImplementation(async (_mp, path) =>
      path === 'Commonplace/Self.md'
        ? renderCommonplaceFile({
            subjectCharacterId: 'friday-1',
            subjectName: 'Friday',
            isSelf: true,
            digests: [{ content: 'I keep the household ledgers.', kind: 'semantic', occurredAt: null, reinforcedImportance: 0.8 }],
            updatedAt: '2026-10-08T00:00:00.000Z',
          }).content
        : null,
    )
    const block = renderSelfCanonBlock(
      await loadCanonForSelfWithCommonplace({
        id: 'friday-1',
        name: 'Friday',
        manifesto: 'I serve the Estate.',
        personality: null,
        description: null,
        identity: null,
        mountPointId: 'mp-1',
      }),
    )
    expect(block).toBe(
      'ALREADY ESTABLISHED about Friday\n[MANIFESTO] I serve the Estate.\n[FROM THE COMMONPLACE BOOK]\n- I keep the household ledgers.',
    )
  })

  it('reads nothing without a vault', async () => {
    const canon = await loadCanonForSelfWithCommonplace({
      id: 'friday-1',
      name: 'Friday',
      manifesto: 'I serve.',
      personality: null,
      description: null,
      identity: null,
      mountPointId: null,
    })
    expect(mockRead).not.toHaveBeenCalled()
    expect(renderSelfCanonBlock(canon)).toBe('ALREADY ESTABLISHED about Friday\n[MANIFESTO] I serve.')
  })
})

describe('characterIdsFromMemoryWrites (watermark trigger input)', () => {
  it('collects the holders of every memories.create in a committed batch', () => {
    expect(
      characterIdsFromMemoryWrites([
        { method: 'memories.create', args: [{ characterId: 'a' }] },
        { method: 'memories.create', args: [{ characterId: 'a' }] },
        { method: 'memories.updateForCharacter', args: ['b', 'm', {}] },
        { method: 'memories.create', args: [{ characterId: 'c' }, { id: 'x' }] },
        { method: 'chats.update', args: ['chat', {}] },
      ]),
    ).toEqual(['a', 'c'])
  })
})
