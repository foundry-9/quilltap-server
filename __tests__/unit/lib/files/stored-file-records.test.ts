/**
 * `lib/files/stored-file-records.ts` (refactor 4.17 Phase 8): stored files as
 * readers see them, a link with its content and its meta, found by link id or
 * by subject (what `files.linkedTo` named).
 */

import {
  findStoredFilesByLinkIds,
  findStoredFilesBySha256,
  findStoredFilesBySubject,
  findStoredFilesBySubjects,
  findStoredFilesBySubjectsAny,
  storedFileNameOf,
  storedMimeTypeOf,
} from '@/lib/files/stored-file-records'

function link(id: string, extra: Record<string, unknown> = {}) {
  return { id, fileName: `${id}.webp`, relativePath: `chat/${id}.webp`, originalFileName: null, originalMimeType: 'image/png', sha256: id.padEnd(64, '0'), fileSizeBytes: 10, ...extra }
}

function repos(opts: { links: string[]; metas: string[]; subjects: Record<string, string[]> }) {
  return {
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => ids.filter(id => opts.links.includes(id)).map(id => link(id))),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter(id => opts.metas.includes(id)).map(id => [id, { linkId: id, category: 'IMAGE', source: 'UPLOADED', tags: [] }])),
      ),
      findLinksBySubjects: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter(id => opts.subjects[id]).map(id => [id, opts.subjects[id]])),
      ),
    },
  }
}

describe('findStoredFilesByLinkIds', () => {
  it('answers each live link in the order asked, with its meta or null, and leaves out ids that name nothing', async () => {
    const r = repos({ links: ['a', 'b'], metas: ['a'], subjects: {} })
    const found = await findStoredFilesByLinkIds(['b', 'gone', 'a', 'b'], r as never)
    expect(found.map(f => [f.linkId, f.meta?.linkId ?? null])).toEqual([['b', null], ['a', 'a']])
    expect(r.docMountFileLinks.findByIdsWithContent).toHaveBeenCalledWith(['b', 'gone', 'a'])
  })

  it('reads nothing for no ids', async () => {
    const r = repos({ links: [], metas: [], subjects: {} })
    expect(await findStoredFilesByLinkIds(['', ''], r as never)).toEqual([])
    expect(r.docMountFileLinks.findByIdsWithContent).not.toHaveBeenCalled()
  })
})

describe('by subject', () => {
  const r = () => repos({
    links: ['a', 'b', 'c'],
    metas: ['a', 'b', 'c'],
    subjects: { chat: ['a', 'b', 'gone'], message: ['b', 'c'], empty: ['gone'] },
  })

  it('lists a subject\'s live links in filing order', async () => {
    expect((await findStoredFilesBySubject('chat', r() as never)).map(f => f.linkId)).toEqual(['a', 'b'])
    expect(await findStoredFilesBySubject('nobody', r() as never)).toEqual([])
  })

  it('maps many subjects, leaving out one whose links are all gone', async () => {
    const found = await findStoredFilesBySubjects(['chat', 'message', 'empty'], r() as never)
    expect([...found.keys()]).toEqual(['chat', 'message'])
    expect(found.get('message')!.map(f => f.linkId)).toEqual(['b', 'c'])
  })

  it('lists a file filed for two subjects once', async () => {
    expect((await findStoredFilesBySubjectsAny(['chat', 'message'], r() as never)).map(f => f.linkId)).toEqual(['a', 'b', 'c'])
  })
})

describe('findStoredFilesBySha256 (the content lookup, #659)', () => {
  it('answers every live link to the content, in the order the links repository gives (oldest first), each with its meta or null', async () => {
    const holders = [link('upload', { mountPointId: 'uploads' }), link('album-copy', { mountPointId: 'vault' })]
    const r = {
      docMountFileLinks: { findBySha256: jest.fn(async () => holders) },
      docMountLinkMeta: {
        findByLinkIds: jest.fn(async (ids: readonly string[]) =>
          new Map(ids.filter(id => id === 'upload').map(id => [id, { linkId: id, category: 'IMAGE', source: 'UPLOADED', tags: [] }]))),
      },
    }
    const found = await findStoredFilesBySha256('f'.repeat(64), r as never)
    expect(r.docMountFileLinks.findBySha256).toHaveBeenCalledWith('f'.repeat(64))
    expect(found.map(f => [f.linkId, f.link.mountPointId, f.meta?.category ?? null])).toEqual([
      ['upload', 'uploads', 'IMAGE'],
      ['album-copy', 'vault', null],
    ])
  })

  it('reads no meta when no link holds the content, and nothing at all for no hash', async () => {
    const r = {
      docMountFileLinks: { findBySha256: jest.fn(async () => []) },
      docMountLinkMeta: { findByLinkIds: jest.fn() },
    }
    expect(await findStoredFilesBySha256('a'.repeat(64), r as never)).toEqual([])
    expect(r.docMountLinkMeta.findByLinkIds).not.toHaveBeenCalled()
    expect(await findStoredFilesBySha256('', r as never)).toEqual([])
    expect(r.docMountFileLinks.findBySha256).toHaveBeenCalledTimes(1)
  })
})

describe('names and types', () => {
  it('a bitmap stored as WebP reads as its stored type; anything else as given, else by name', () => {
    expect(storedMimeTypeOf(link('x') as never)).toBe('image/webp')
    expect(storedMimeTypeOf({ fileName: 'notes.pdf', relativePath: 'notes.pdf', originalMimeType: 'application/pdf' })).toBe('application/pdf')
    expect(storedMimeTypeOf({ fileName: 'notes.md', relativePath: 'notes.md', originalMimeType: null })).toMatch(/^text\/markdown/)
  })

  it('a file\'s name is the one it was stored under by its writer, else its name in the store', () => {
    expect(storedFileNameOf({ fileName: 'a.webp', originalFileName: 'a.png' })).toBe('a.png')
    expect(storedFileNameOf({ fileName: 'a.webp', originalFileName: null })).toBe('a.webp')
  })
})
