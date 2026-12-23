/**
 * One browser for stored files (refactor 4.17 spec 7 §5.10; "The Library
 * browser" in docs/developer/rules/document-stores.md). A screen that browses
 * a store is `LibraryBrowser` (`components/library/`) handed a view from
 * `lib/library/views.ts`, never a second browser beside it:
 *
 *  - outside `components/library/`, nothing renders `FolderBrowserShell` but
 *    the item-family browsers, which browse Wardrobe, Inventory, Atlas and
 *    Disguises items rather than a store's files;
 *  - outside `components/library/`, nothing fetches a store's listing
 *    (`GET /api/v1/mount-points/<id>/files`), My Photos' listing
 *    (`GET /api/v1/photos?…`; `?action=albums`, the album selector's list of
 *    albums, is not a listing of files) or a character's Avatar Rolls
 *    (`GET /api/v1/characters/<id>/avatar-rolls`), and nothing keys a photos
 *    listing (`queryKeys.photos.list`);
 *  - the retired names stay retired: no `components/document-browser/`
 *    import, and no `DocumentStoreBrowser`, `UploadsStoreBrowser` or
 *    `ProjectStoreBrowser`.
 *
 * The picture views' clauses arrived with those views (Phase 9).
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']
const LIBRARY = 'components/library/'
/** Where a listing may be read: the React browser, its requests shared with Angular, and Angular's browser (5.0 port). */
const LISTING_HOMES = [LIBRARY, 'lib/library/', 'web/src/app/surfaces/library/']
const inListingHome = (rel: string) => LISTING_HOMES.some((home) => rel.startsWith(home))

/** Item-family browsers on the shared shell: they list items, not a store's files. */
const ITEM_FAMILY_SHELLS = [
  'components/atlas/AtlasBrowser.tsx',
  'components/disguises/DisguisesBrowser.tsx',
  'components/inventory/InventoryBrowser.tsx',
  'components/wardrobe/WardrobeBrowser.tsx',
]

const SHELL_HOME = 'components/item-browser/'

const SHELL_USE = /\bFolderBrowserShell\b/
/** `/api/v1/mount-points/${id}/files` with nothing after `files`: the listing, not a file. */
const LISTING_FETCH = /\/api\/v1\/mount-points\/\$\{[^}]+\}\/files(?=[`'"?])/
/** `/api/v1/photos?…` that is not `?action=…`: the My Photos listing, a page at a time. */
const PHOTOS_LISTING_FETCH = /\/api\/v1\/photos\?(?!action=)/
/** `…/avatar-rolls` with nothing after it but a query: the listing, not one roll's action. */
const ROLLS_LISTING_FETCH = /\/avatar-rolls(?=[`'"?])/
const PHOTOS_LISTING_KEY = /queryKeys\.photos\.list\(/
/** Where a path is declared or served, not fetched. */
const SERVER_SIDE = ['server/routes/', 'lib/api/contract/']
const RETIRED_NAMES = /\b(DocumentStoreBrowser|UploadsStoreBrowser|ProjectStoreBrowser|useDocumentStoreSource|AvatarSelector|ImageGallery|AvatarRollsSection|useGalleryData|useCharacterPhotosQuery|useAvatarRolls)\b|components\/document-browser\/|components\/images\/(image-gallery|avatar-selector)/

const files = readSourceFiles({ roots: ROOTS }).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))
/** The Angular app's sources, specs aside (a spec names the addresses it stubs). */
const webFiles = readSourceFiles({ roots: ['web/src'] })
  .filter((f) => !/\.spec\.ts$/.test(f.rel))
  .map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

describe('one Library browser', () => {
  it('renders the folder shell over a store only inside components/library/', () => {
    const users = files
      .filter((f) => !f.rel.startsWith(LIBRARY) && !f.rel.startsWith(SHELL_HOME) && SHELL_USE.test(f.code))
      .map((f) => f.rel)
      .sort()
    expect(users).toEqual(ITEM_FAMILY_SHELLS)
  })

  it('library code does render the shell (the fence is not vacuous)', () => {
    expect(files.some((f) => f.rel === `${LIBRARY}LibraryBrowser.tsx` && SHELL_USE.test(f.code))).toBe(true)
  })

  it('fetches a store listing only inside the Library', () => {
    const fetchers = [...files, ...webFiles].filter((f) => LISTING_FETCH.test(f.code)).map((f) => f.rel)
    expect(fetchers.length).toBeGreaterThan(0)
    expect(fetchers.filter((rel) => !inListingHome(rel))).toEqual([])
  })

  it.each([
    ['My Photos', PHOTOS_LISTING_FETCH],
    ['Avatar Rolls', ROLLS_LISTING_FETCH],
    ['the photos listing key', PHOTOS_LISTING_KEY],
  ])('reads %s only inside the Library', (_name, pattern) => {
    // The routes and the registry that declares them name their own paths.
    const readers = [...files, ...webFiles]
      .filter((f) => !SERVER_SIDE.some((root) => f.rel.startsWith(root)) && pattern.test(f.code))
      .map((f) => f.rel)
    expect(readers.length).toBeGreaterThan(0)
    expect(readers.filter((rel) => !inListingHome(rel))).toEqual([])
  })

  it('keeps the retired browser names retired', () => {
    expect(files.filter((f) => RETIRED_NAMES.test(f.code)).map((f) => f.rel)).toEqual([])
  })
})
