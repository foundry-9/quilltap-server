/** What a Library view says while its store is looked up or missing, and its root, search box and empty line. */

import { storeNotice, viewWording, type StoreLookup } from '@/lib/library/wording'
import { avatarRollsView, characterAlbumView, filesView, photosView, projectFilesView, storeView } from '@/lib/library/views'

const found: StoreLookup = { storeId: 's1', resolving: false, unreachable: false }
const looking: StoreLookup = { storeId: null, resolving: true, unreachable: false }
const down: StoreLookup = { storeId: null, resolving: false, unreachable: true }
const none: StoreLookup = { storeId: null, resolving: false, unreachable: false }

describe('storeNotice', () => {
  it.each([
    [filesView(), 'Fetching Quilltap Uploads…', 'Quilltap Uploads could not be reached just now.', /has not been built yet/],
    [projectFilesView('p'), "Finding the project's shelves…", 'The project’s document store could not be reached just now.', /no document store of its own/],
    [characterAlbumView('c'), 'Finding the character’s vault…', 'The character’s vault could not be reached just now.', /no vault yet/],
  ])('speaks for $id while looking, unreachable and missing', (view, resolving, unreachable, missing) => {
    expect(storeNotice(view, looking)).toBe(resolving)
    expect(storeNotice(view, down)).toBe(unreachable)
    expect(storeNotice(view, none)).toMatch(missing)
    expect(storeNotice(view, found)).toBeNull()
  })

  it('says nothing for a store named by id, or a view that is no store', () => {
    expect(storeNotice(storeView('s1'), none)).toBeNull()
    expect(storeNotice(photosView(), looking)).toBeNull()
    expect(storeNotice(avatarRollsView('c'), none)).toBeNull()
  })
})

describe('viewWording', () => {
  it('words the roll-up of every album', () => {
    const w = viewWording(photosView())
    expect(w.root).toBe('My Photos')
    expect(w.search).toBe('Search by prompt, caption, scene, or tag…')
    expect(w.empty).toMatch(/^Nothing pinned to the wall yet/)
  })

  it('words one album apart from the roll-up', () => {
    expect(viewWording(photosView('s1'))).toEqual({
      root: null,
      search: 'Search this album…',
      empty: 'Nothing filed in this album yet.',
    })
  })

  it('words a character’s album and rolls', () => {
    expect(viewWording(characterAlbumView('c'))).toEqual({
      root: 'Photo Album',
      search: 'Search this album…',
      empty: 'No photos in the album yet.',
    })
    expect(viewWording(avatarRollsView('c'))).toEqual({
      root: 'Avatar Rolls',
      search: 'Search the avatar rolls…',
      empty: 'No avatar rolls yet.',
    })
  })

  it('leaves a plain store to the browser', () => {
    expect(viewWording(filesView())).toEqual({ root: null, search: 'Search this store…', empty: '' })
  })
})
