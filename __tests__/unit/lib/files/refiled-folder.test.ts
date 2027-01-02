/**
 * `filedFolderPaths` (`lib/files/refiled-folder.ts`, refactor 4.17 Phase 8):
 * the folder a picture was filed under is its link's, except for a link a
 * re-filing path put under Uploads `recovered/`, `restored/` or `imported/`,
 * whose meta records the folder it was filed under (`refiledFromFolder`,
 * refactor 4.17 Phase 11), or (a `.qtap` import from Phase 8 part 2) whose
 * path below `imported/` does. No `files` row is read.
 */

import { filedFolderPaths, folderBelowRefiled, folderPathOfLink } from '@/lib/files/refiled-folder'
import { fakeRepositories } from '../../../helpers/fake-repositories'

/** Link meta by link id, each with the folder it records (or none). */
function repos(meta: Record<string, string | null> = {}) {
  return {
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => id in meta).map((id) => [id, { linkId: id, refiledFromFolder: meta[id] }]))),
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
  it('reads the folder a re-filed link\'s meta records, and only for re-filed links', async () => {
    const r = repos({
      'link-recovered': '/story-backgrounds/',
      'link-restored': '/character-avatars/',
      'link-plain': '/character-avatars/',
    })
    const out = await filedFolderPaths([
      { id: 'link-recovered', relativePath: 'recovered/scene.webp' },
      { id: 'link-restored', relativePath: 'restored/portrait.webp' },
      { id: 'link-plain', relativePath: 'story-backgrounds/new.webp' },
    ], r as never)
    expect(out.get('link-recovered')).toBe('/story-backgrounds/')
    expect(out.get('link-restored')).toBe('/character-avatars/')
    // Not re-filed: its own folder, whatever its meta says.
    expect(out.get('link-plain')).toBe('/story-backgrounds/')
    expect(r.docMountLinkMeta.findByLinkIds).toHaveBeenCalledWith(['link-recovered', 'link-restored'])
  })

  it('keeps the link\'s own folder when its meta records none or the root, and reads no meta when nothing was re-filed', async () => {
    const r = repos({ 'link-imported': '/', 'link-recovered': null })
    const out = await filedFolderPaths([
      { id: 'link-imported', relativePath: 'imported/a.webp' },
      { id: 'link-recovered', relativePath: 'recovered/b.webp' },
      { id: 'link-no-meta', relativePath: 'restored/c.webp' },
    ], r as never)
    expect(out.get('link-imported')).toBe('/imported/')
    expect(out.get('link-recovered')).toBe('/recovered/')
    expect(out.get('link-no-meta')).toBe('/restored/')
    const none = repos()
    await filedFolderPaths([{ id: 'l', relativePath: 'chat/a.webp' }], none as never)
    expect(none.docMountLinkMeta.findByLinkIds).not.toHaveBeenCalled()
  })

  it('never throws: a failed meta read keeps the links\' own folders', async () => {
    const r = { docMountLinkMeta: { findByLinkIds: jest.fn(async () => { throw new Error('db gone') }) } }
    const out = await filedFolderPaths([{ id: 'l', relativePath: 'recovered/a.webp' }], r as never)
    expect(out.get('l')).toBe('/recovered/')
  })

  it('throws with strict, for a caller that deletes by the folder', async () => {
    const fake = fakeRepositories({})
    fake.failReads('docMountLinkMeta', 'findByLinkIdsOrThrow')
    await expect(filedFolderPaths([{ id: 'l', relativePath: 'recovered/a.webp' }], fake.container, { strict: true })).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('reads a re-filed import\'s folder from its path when its meta records none (refactor 4.17 Phase 8 part 2)', async () => {
    const r = repos({ 'link-imported': null })
    const out = await filedFolderPaths([{ id: 'link-imported', relativePath: 'imported/story-backgrounds/dusk.webp' }], r as never)
    expect(out.get('link-imported')).toBe('/story-backgrounds/')
  })

  it('prefers the folder the meta records over the one the import path records', async () => {
    const r = repos({ 'link-imported': '/character-avatars/' })
    const out = await filedFolderPaths([{ id: 'link-imported', relativePath: 'imported/story-backgrounds/dusk.webp' }], r as never)
    expect(out.get('link-imported')).toBe('/character-avatars/')
  })
})
