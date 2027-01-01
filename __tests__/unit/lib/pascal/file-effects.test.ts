/**
 * Custom tools — the `file` effect applier: where a filing goes, what the
 * engine names it, what the document holds, and what the run records.
 *
 * The load-bearing promises: no path is ever built from text a character or a
 * model supplied; a filing never overwrites anything; the destination is
 * resolved only through `resolveOwnerStore` (as a writer, with `ensure`); the
 * write goes through the document core; and a filing that cannot land never
 * sinks the roll.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({ characters: {}, projects: {}, groups: {} })),
}))

jest.mock('@/lib/mount-index/reach', () => ({
  resolveOwnerStore: jest.fn(),
}))

jest.mock('@/lib/doc-edit/path-resolver', () => ({
  resolveDocEditPath: jest.fn(),
}))

jest.mock('@/lib/doc-edit/uri-producers', () => ({
  uriForResolvedPath: jest.fn(),
}))

jest.mock('@/lib/documents/core', () => ({
  createDocument: jest.fn(),
}))

jest.mock('@/lib/memory/time/clock', () => ({
  memoryDateStamp: jest.fn(() => '2026-11-30'),
}))

import {
  applyFileEffects,
  buildFiledDocument,
  cleanFiledTitle,
  filedDocumentName,
  FILED_TITLE_MAX_LENGTH,
  type ApplyFileEffectsParams,
} from '@/lib/pascal/file-effects'
import { applyCustomToolEffects } from '@/lib/pascal/side-effects'
import { resolveOwnerStore } from '@/lib/mount-index/reach'
import { resolveDocEditPath } from '@/lib/doc-edit/path-resolver'
import { uriForResolvedPath } from '@/lib/doc-edit/uri-producers'
import { createDocument } from '@/lib/documents/core'
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser'
import type { ResolvedFiling } from '@/lib/pascal/custom-tools'

const mockOwnerStore = resolveOwnerStore as jest.Mock
const mockResolvePath = resolveDocEditPath as jest.Mock
const mockUri = uriForResolvedPath as jest.Mock
const mockWrite = createDocument as jest.Mock

const NOW = Date.parse('2026-11-30T14:32:07Z')

const filing = (over: Partial<ResolvedFiling> = {}): ResolvedFiling => ({
  store: 'project',
  folder: 'Archive Answers',
  title: 'Who signed the Meridian charter?',
  content: 'Three signatures, one of them forged.',
  ...over,
})

function params(over: Partial<ApplyFileEffectsParams> = {}): ApplyFileEffectsParams {
  return {
    userId: 'user-1',
    chatId: 'chat-1',
    toolName: 'archive_query',
    toolTitle: 'The Meridian Archive',
    projectId: 'proj-1',
    chatTitle: 'Night Shift',
    characterId: 'char-1',
    characterName: 'Riya',
    nowMs: NOW,
    filings: [{ index: 0, file: filing() }],
    ...over,
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockOwnerStore.mockImplementation(async (scope: string, id: string | null) => ({
    scope,
    mountPointId: `mount-${scope}`,
    owner: { id, name: scope },
  }))
  mockResolvePath.mockImplementation(async (_scope: string, relativePath: string, ctx: { mountPoint: string }) => ({
    absolutePath: '',
    scope: 'document_store',
    mountPointId: ctx.mountPoint,
    mountPointName: 'The Estate',
    basePath: '',
    relativePath,
  }))
  mockUri.mockImplementation(async (resolved: { relativePath: string }) => `qtap://The Estate/${resolved.relativePath}`)
  mockWrite.mockResolvedValue({ created: true, mtime: 1 })
})

describe('cleanFiledTitle', () => {
  it('keeps letters, digits, spaces and hyphens, and nothing else', () => {
    expect(cleanFiledTitle('Who signed the Meridian charter?')).toBe('Who signed the Meridian charter')
    expect(cleanFiledTitle('a/b\\c:d*e?"f<g>h|i')).toBe('abcdefghi')
    expect(cleanFiledTitle('../../etc/passwd')).toBe('etcpasswd')
    expect(cleanFiledTitle('Deck 4 — re-entry (log #12)')).toBe('Deck 4 re-entry log 12')
  })

  it('keeps letters of any script', () => {
    expect(cleanFiledTitle('Suparṇā’s lettre à Zoë')).toBe('Suparṇās lettre à Zoë')
  })

  it('collapses whitespace, newlines included', () => {
    expect(cleanFiledTitle('  the   seal \n of\tthe  house ')).toBe('the seal of the house')
  })

  it('clips to the cap and never ends on a space', () => {
    const long = `${'word '.repeat(40)}`
    const cleaned = cleanFiledTitle(long)
    expect(cleaned.length).toBeLessThanOrEqual(FILED_TITLE_MAX_LENGTH)
    expect(cleaned).toBe(cleaned.trim())
  })

  it('is empty when nothing is left', () => {
    expect(cleanFiledTitle('???')).toBe('')
    expect(cleanFiledTitle('   ')).toBe('')
  })
})

describe('filedDocumentName', () => {
  it('is <date> <title> <suffix>.md', () => {
    expect(filedDocumentName({ date: '2026-11-30', title: 'Who signed it?', toolName: 'archive_query', suffix: '3fa9' })).toBe(
      '2026-11-30 Who signed it 3fa9.md'
    )
  })

  it('falls back to the tool\'s name when the title cleans to nothing', () => {
    expect(filedDocumentName({ date: '2026-11-30', title: '?!', toolName: 'archive_query', suffix: '3fa9' })).toBe(
      '2026-11-30 archive_query 3fa9.md'
    )
  })
})

describe('buildFiledDocument', () => {
  const build = (over: Partial<Parameters<typeof buildFiledDocument>[0]> = {}) =>
    buildFiledDocument({
      toolName: 'archive_query',
      toolTitle: 'The Meridian Archive',
      chatId: 'chat-1',
      chatTitle: 'Night Shift',
      characterName: 'Riya',
      nowMs: NOW,
      title: 'Who signed the Meridian charter?',
      content: 'Three signatures, one of them forged.',
      ...over,
    })

  it('opens with provenance frontmatter, then the title as a heading, then the content', () => {
    const document = build()
    const parsed = parseFrontmatter(document)
    expect(parsed.data).toEqual({
      source: 'custom-tool',
      tool: 'archive_query',
      tool_title: 'The Meridian Archive',
      chat: 'chat-1',
      chat_title: 'Night Shift',
      character: 'Riya',
      filed_at: '2026-11-30T14:32:07.000Z',
    })
    expect(document.slice(parsed.bodyStartOffset)).toBe(
      '\n# Who signed the Meridian charter?\n\nThree signatures, one of them forged.\n'
    )
  })

  it('sets no policy key: a filed document is read, embedded and searched like any other', () => {
    const data = parseFrontmatter(build()).data!
    for (const key of ['embed', 'character_read', 'character_write']) expect(data).not.toHaveProperty(key)
  })

  it('leaves the character out for a run nobody made', () => {
    expect(parseFrontmatter(build({ characterName: null })).data).not.toHaveProperty('character')
  })

  it('titles the document after the tool when the title rendered empty', () => {
    expect(build({ title: '   ' })).toContain('\n# The Meridian Archive\n')
  })

  it('keeps a title on one line, so it cannot write a second heading', () => {
    expect(build({ title: 'First line\n# Injected heading' })).toContain('\n# First line # Injected heading\n')
  })

  it('cannot be given frontmatter by the content: the content sits below the heading', () => {
    const document = build({ content: '---\ncharacter_read: false\n---\nHidden?' })
    expect(parseFrontmatter(document).data).not.toHaveProperty('character_read')
  })
})

describe('applyFileEffects — where a filing goes', () => {
  it('files into the chat\'s project, as a writer, without asking the roster', async () => {
    await applyFileEffects(params())
    expect(mockOwnerStore).toHaveBeenCalledWith('project', 'proj-1', expect.anything(), {
      ensure: { folder: 'Archive Answers', onFolderFailure: 'throw' },
      archived: 'refuse',
      context: 'pascal-file-effect',
    })
  })

  it('files into the rolling character\'s vault', async () => {
    await applyFileEffects(params({ filings: [{ index: 0, file: filing({ store: 'character' }) }] }))
    expect(mockOwnerStore.mock.calls[0].slice(0, 2)).toEqual(['character', 'char-1'])
  })

  it('files into Quilltap General', async () => {
    await applyFileEffects(params({ filings: [{ index: 0, file: filing({ store: 'general' }) }] }))
    expect(mockOwnerStore.mock.calls[0].slice(0, 2)).toEqual(['general', null])
  })

  it('skips a project filing when the chat has no project', async () => {
    const applied = await applyFileEffects(params({ projectId: null }))
    expect(applied).toEqual([])
    expect(mockOwnerStore).not.toHaveBeenCalled()
    expect(mockWrite).not.toHaveBeenCalled()
  })

  it('skips a character filing when nobody in particular made the run', async () => {
    const applied = await applyFileEffects(
      params({ characterId: null, characterName: null, filings: [{ index: 0, file: filing({ store: 'character' }) }] })
    )
    expect(applied).toEqual([])
    expect(mockWrite).not.toHaveBeenCalled()
  })

  it('skips a character filing when the character is archived (the resolver refuses)', async () => {
    mockOwnerStore.mockResolvedValue(null)
    const applied = await applyFileEffects(params({ filings: [{ index: 0, file: filing({ store: 'character' }) }] }))
    expect(applied).toEqual([])
    expect(mockWrite).not.toHaveBeenCalled()
  })

  it('still files to General for a run nobody made', async () => {
    const applied = await applyFileEffects(
      params({ characterId: null, characterName: null, filings: [{ index: 0, file: filing({ store: 'general' }) }] })
    )
    expect(applied).toHaveLength(1)
    expect(mockWrite.mock.calls[0][1]).not.toContain('character:')
  })

  it('resolves a folder once for two filings into it', async () => {
    await applyFileEffects(
      params({ filings: [{ index: 0, file: filing() }, { index: 1, file: filing({ title: 'Another' }) }] })
    )
    expect(mockOwnerStore).toHaveBeenCalledTimes(1)
    expect(mockWrite).toHaveBeenCalledTimes(2)
  })
})

describe('applyFileEffects — the write', () => {
  it('names the file itself: the author\'s folder, the date, the cleaned title, four random hex characters', async () => {
    await applyFileEffects(params())
    const [scope, relativePath, ctx] = mockResolvePath.mock.calls[0]
    expect(scope).toBe('document_store')
    expect(relativePath).toMatch(/^Archive Answers\/2026-11-30 Who signed the Meridian charter [0-9a-f]{4}\.md$/)
    // Addressed by the id the owner resolver named, as the engine's own write.
    expect(ctx).toEqual({ mountPoint: 'mount-project', operatorOverride: true })
  })

  it('never lets a rendered title climb out of the folder', async () => {
    await applyFileEffects(params({ filings: [{ index: 0, file: filing({ title: '../../Prompts/system' }) }] }))
    const relativePath = mockResolvePath.mock.calls[0][1] as string
    expect(relativePath.startsWith('Archive Answers/')).toBe(true)
    expect(relativePath.split('/')).toHaveLength(2)
    expect(relativePath).not.toContain('..')
  })

  it('gives two filings of one title two different names, so neither overwrites the other', async () => {
    await applyFileEffects(params({ filings: [{ index: 0, file: filing() }, { index: 1, file: filing() }] }))
    const [first, second] = mockResolvePath.mock.calls.map((call) => call[1])
    expect(first).not.toBe(second)
  })

  it('writes through the document core', async () => {
    await applyFileEffects(params())
    expect(mockWrite).toHaveBeenCalledTimes(1)
    const [resolved, document] = mockWrite.mock.calls[0]
    expect(resolved.mountPointId).toBe('mount-project')
    expect(document).toContain('source: custom-tool')
    expect(document).toContain('# Who signed the Meridian charter?')
    expect(document).toContain('Three signatures, one of them forged.')
  })

  it('refuses a folder the loader would have refused, as a last look', async () => {
    const applied = await applyFileEffects(params({ filings: [{ index: 0, file: filing({ folder: '../Elsewhere' }) }] }))
    expect(applied).toEqual([])
    expect(mockOwnerStore).not.toHaveBeenCalled()
    expect(mockWrite).not.toHaveBeenCalled()
  })
})

describe('applyFileEffects — the record', () => {
  it('records file.<store> with the document\'s published address', async () => {
    const applied = await applyFileEffects(params())
    expect(applied).toHaveLength(1)
    expect(applied[0].index).toBe(0)
    expect(applied[0].applied.target).toBe('file.project')
    expect(applied[0].applied.next).toMatch(/^qtap:\/\/The Estate\/Archive Answers\/2026-11-30 .* [0-9a-f]{4}\.md$/)
  })

  it('never records an address that says self', async () => {
    const applied = await applyFileEffects(params({ filings: [{ index: 0, file: filing({ store: 'character' }) }] }))
    expect(String(applied[0].applied.next)).not.toMatch(/qtap:\/\/self\b/)
    expect(mockUri).toHaveBeenCalledTimes(1)
  })

  it('never throws: a write that fails is dropped and the others still land', async () => {
    mockWrite.mockRejectedValueOnce(new Error('disk full'))
    const applied = await applyFileEffects(
      params({ filings: [{ index: 0, file: filing() }, { index: 1, file: filing({ title: 'Second' }) }] })
    )
    expect(applied.map((entry) => entry.index)).toEqual([1])
  })

  it('never throws: a folder that cannot be made drops the filing', async () => {
    mockOwnerStore.mockRejectedValue(new Error('cannot make the folder'))
    await expect(applyFileEffects(params())).resolves.toEqual([])
  })
})

describe('applyCustomToolEffects — filings are applied last', () => {
  it('hands the run\'s filing context to the applier and merges the result in effect order', async () => {
    const applied = await applyCustomToolEffects({
      userId: 'user-1',
      chatId: 'chat-1',
      toolName: 'archive_query',
      effects: [{ index: 0, skipped: 'condition did not hold' }, { index: 1, file: filing() }],
      cascade: null,
      characterId: 'char-1',
      metadataSnapshot: {},
      nowMs: NOW,
      filing: { toolTitle: 'The Meridian Archive', projectId: 'proj-1', chatTitle: 'Night Shift', characterName: 'Riya' },
    })
    expect(applied).toHaveLength(1)
    expect(applied[0].target).toBe('file.project')
    expect(mockWrite.mock.calls[0][1]).toContain('tool_title: The Meridian Archive')
    expect(mockWrite.mock.calls[0][1]).toContain('character: Riya')
  })

  it('skips filings, without throwing, when an entrance supplies no filing context', async () => {
    const applied = await applyCustomToolEffects({
      userId: 'user-1',
      chatId: 'chat-1',
      toolName: 'archive_query',
      effects: [{ index: 0, file: filing() }],
      cascade: null,
      characterId: 'char-1',
      metadataSnapshot: {},
    })
    expect(applied).toEqual([])
    expect(mockWrite).not.toHaveBeenCalled()
  })
})
