/**
 * One browser for stored files (refactor 4.17 spec 7 §5.10; "The Library
 * browser" in docs/developer/rules/document-stores.md). A screen that browses
 * a store is `qt-library-browser` (`web/src/app/surfaces/library/`) handed a view
 * from `lib/library/views.ts`, never a second browser beside it:
 *
 *  - outside that folder, nothing draws `qt-folder-browser-shell` but the
 *    item-family browsers, which browse Wardrobe, Inventory, Atlas and
 *    Disguises items rather than a store's files;
 *  - outside it, nothing fetches a store's listing
 *    (`GET /api/v1/mount-points/<id>/files`), My Photos' listing
 *    (`GET /api/v1/photos?…`; `?action=albums`, the album selector's list of
 *    albums, is not a listing of files) or a character's Avatar Rolls
 *    (`GET /api/v1/characters/<id>/avatar-rolls`), and nothing keys a photos
 *    listing (`queryKeys.photos.list`).
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree'

const LIBRARY = 'web/src/app/surfaces/library/'
/** Where a listing may be read: the browser, and the requests it shares through `lib/`. */
const LISTING_HOMES = [LIBRARY, 'lib/library/']
const inListingHome = (rel: string) => LISTING_HOMES.some((home) => rel.startsWith(home))

/** Item-family browsers on the shared shell: they list items, not a store's files. */
const ITEM_FAMILY_SHELLS = ['atlas', 'disguises', 'inventory', 'wardrobe'].map((family) => `web/src/app/surfaces/${family}/${family}-browser.ts`)

const SHELL_USE = /<qt-folder-browser-shell\b/
/** `/api/v1/mount-points/${id}/files` with nothing after `files`: the listing, not a file. */
const LISTING_FETCH = /\/api\/v1\/mount-points\/\$\{[^}]+\}\/files(?=[`'"?])/
/** `/api/v1/photos?…` that is not `?action=…`: the My Photos listing, a page at a time. */
const PHOTOS_LISTING_FETCH = /\/api\/v1\/photos\?(?!action=)/
/** `…/avatar-rolls` with nothing after it but a query: the listing, not one roll's action. */
const ROLLS_LISTING_FETCH = /\/avatar-rolls(?=[`'"?])/
const PHOTOS_LISTING_KEY = /queryKeys\.photos\.list\(/
/** Where a path is declared or served, not fetched. */
const SERVER_SIDE = ['server/routes/', 'lib/api/contract/']

const files = readSourceFiles({ roots: ['lib', 'web/src'] }).map((f) => ({ rel: f.rel, code: stripComments(f.text) }))

describe('one Library browser', () => {
  it('draws the folder shell over a store only inside the Library', () => {
    const users = files.filter((f) => SHELL_USE.test(f.code)).map((f) => f.rel).sort()
    expect(users.filter((rel) => !rel.startsWith(LIBRARY))).toEqual(ITEM_FAMILY_SHELLS)
    // Library code does draw it: the fence is not vacuous.
    expect(users.some((rel) => rel.startsWith(LIBRARY))).toBe(true)
  })

  it('fetches a store listing only inside the Library', () => {
    const fetchers = files.filter((f) => LISTING_FETCH.test(f.code)).map((f) => f.rel)
    expect(fetchers.length).toBeGreaterThan(0)
    expect(fetchers.filter((rel) => !inListingHome(rel))).toEqual([])
  })

  it.each([
    ['My Photos', PHOTOS_LISTING_FETCH],
    ['Avatar Rolls', ROLLS_LISTING_FETCH],
    ['the photos listing key', PHOTOS_LISTING_KEY],
  ])('reads %s only inside the Library', (_name, pattern) => {
    // The routes and the registry that declares them name their own paths.
    const readers = files
      .filter((f) => !SERVER_SIDE.some((root) => f.rel.startsWith(root)) && pattern.test(f.code))
      .map((f) => f.rel)
    expect(readers.length).toBeGreaterThan(0)
    expect(readers.filter((rel) => !inListingHome(rel))).toEqual([])
  })
})
