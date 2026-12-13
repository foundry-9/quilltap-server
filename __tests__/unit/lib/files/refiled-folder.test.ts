/**
 * `filedFolderPaths` (`lib/files/refiled-folder.ts`, refactor 4.17 Phase 8):
 * the folder a picture was filed under is its link's, except for a link a
 * re-filing path put under Uploads `recovered/`, `restored/` or `imported/`,
 * whose row still records the folder it was filed under, or (a `.qtap`
 * import from Phase 8 part 2, which writes no row) whose path below
 * `imported/` does.
 */

import { filedFolderPaths, folderBelowRefiled, folderPathOfLink } from '@/lib/files/refiled-folder'

function repos(rows: Array<{ id: string; mountLinkId?: string | null; folderPath?: string | null }>, aliases: Record<string, string[]> = {}) {
  return {
    files: {
      findByIdsOrMountLinkIds: jest.fn(async (ids: readonly string[]) =>
        rows.filter((r) => ids.includes(r.id) || (!!r.mountLinkId && ids.includes(r.mountLinkId)))),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => aliases[linkId] ?? []),
    },
  }
}

describe('folderPathOfLink', () => {
  it('is the link\'s folder in the /folder/ form, / at the root', () => {
    expect(folderPathOfLink('story-backgrounds/a.webp')).toBe('/story-backgrounds/')
    expect(folderPathOfLink('a.webp')).toBe('/')
  })
})

describe('folderBelowRefiled', () => {
  it('is the folder a re-filed link\'s path records below its re-filed folder, null directly in it or elsewhere', () => {
    expect(folderBelowRefiled('imported/story-backgrounds/dusk.webp')).toBe('/story-backgrounds/')
    expect(folderBelowRefiled('imported/dusk.webp')).toBeNull()
    expect(folderBelowRefiled('story-backgrounds/dusk.webp')).toBeNull()
  })
})

describe('filedFolderPaths', () => {
  it('reads the recorded folder of a re-filed link, by its recorded link or its alias', async () => {
    const r = repos(
      [
        { id: 'row-1', mountLinkId: 'link-recovered', folderPath: '/story-backgrounds/' },
        { id: 'row-2', mountLinkId: null, folderPath: '/character-avatars/' },
      ],
      { 'link-restored': ['row-2'] },
    )
    const out = await filedFolderPaths([
      { id: 'link-recovered', relativePath: 'recovered/scene.webp' },
      { id: 'link-restored', relativePath: 'restored/portrait.webp' },
      { id: 'link-plain', relativePath: 'story-backgrounds/new.webp' },
    ], r as never)
    expect(out.get('link-recovered')).toBe('/story-backgrounds/')
    expect(out.get('link-restored')).toBe('/character-avatars/')
    expect(out.get('link-plain')).toBe('/story-backgrounds/')
    expect(r.files.findByIdsOrMountLinkIds).toHaveBeenCalledWith(['link-recovered', 'link-restored'])
  })

  it('keeps the link\'s own folder when the row records none, and reads no row when nothing was re-filed', async () => {
    const r = repos([{ id: 'row-1', mountLinkId: 'link-imported', folderPath: '/' }])
    expect((await filedFolderPaths([{ id: 'link-imported', relativePath: 'imported/a.webp' }], r as never)).get('link-imported')).toBe('/imported/')
    const none = repos([])
    await filedFolderPaths([{ id: 'l', relativePath: 'chat/a.webp' }], none as never)
    expect(none.files.findByIdsOrMountLinkIds).not.toHaveBeenCalled()
  })

  it('never throws: a failed row read keeps the links\' own folders', async () => {
    const r = { files: { findByIdsOrMountLinkIds: jest.fn(async () => { throw new Error('db gone') }) }, docMountLinkAliases: {} }
    const out = await filedFolderPaths([{ id: 'l', relativePath: 'recovered/a.webp' }], r as never)
    expect(out.get('l')).toBe('/recovered/')
  })

  it('reads a re-filed import\'s folder from its path when no row records one (refactor 4.17 Phase 8 part 2)', async () => {
    const r = repos([])
    const out = await filedFolderPaths([{ id: 'link-imported', relativePath: 'imported/story-backgrounds/dusk.webp' }], r as never)
    expect(out.get('link-imported')).toBe('/story-backgrounds/')
  })
})
