/**
 * One browser for stored files (refactor 4.17 spec 7 §5.10; "The Library
 * browser" in docs/developer/rules/document-stores.md). A screen that browses
 * a store is `qt-library-browser` (`web/src/app/surfaces/library/`) handed a view
 * from `lib/library/views.ts`, never a second browser beside it:
 *
 *  - nothing else draws `qt-folder-browser-shell` but the item-family browsers,
 *    which browse Wardrobe, Inventory, Atlas and Disguises items rather than a
 *    store's files;
 *  - nothing else fetches a store's listing
 *    (`GET /api/v1/mount-points/<id>/files`), My Photos' listing
 *    (`GET /api/v1/photos?…`; `?action=albums`, the album selector's list of
 *    albums, is not a listing of files) or a character's Avatar Rolls
 *    (`GET /api/v1/characters/<id>/avatar-rolls`), and nothing else keys a photos
 *    listing (`queryKeys.photos.list`).
 */

import { defineFence } from '../../helpers/fence'

const LIBRARY = 'web/src/app/surfaces/library/'
const SOURCE = `${LIBRARY}library-source.ts`
const LISTING = `${LIBRARY}library-listing.ts`

const TREE = {
  door: `qt-library-browser (${LIBRARY}) with a view from lib/library/views.ts`,
  roots: ['lib', 'web/src'],
  sees: [SOURCE, LISTING, 'lib/library/source.ts'],
} as const

const ITEM_FAMILY = 'browses the items of its family, not the files of a store'

defineFence({
  ...TREE,
  name: 'the folder shell drawn over a store',
  find: /<qt-folder-browser-shell\b/,
  allowed: {
    [LISTING]: { reason: 'the one browser of stored files', matches: 1 },
    'web/src/app/surfaces/atlas/atlas-browser.ts': { reason: ITEM_FAMILY, matches: 1 },
    'web/src/app/surfaces/disguises/disguises-browser.ts': { reason: ITEM_FAMILY, matches: 1 },
    'web/src/app/surfaces/inventory/inventory-browser.ts': { reason: ITEM_FAMILY, matches: 1 },
    'web/src/app/surfaces/wardrobe/wardrobe-browser.ts': { reason: ITEM_FAMILY, matches: 1 },
  },
  catches: ['const template = `<qt-folder-browser-shell [state]="state">`'],
  passes: ['const template = `<qt-library-browser [view]="view" />`'],
})

defineFence({
  ...TREE,
  name: "a store's listing fetched",
  // With nothing after `files`: the listing, not a file.
  find: /\/api\/v1\/mount-points\/\$\{[^}]+\}\/files(?=[`'"?])/,
  allowed: { 'lib/library/source.ts': { reason: 'the request the browser makes', matches: 1 } },
  catches: ['apiFetch(`/api/v1/mount-points/${id}/files`)', 'apiFetch(`/api/v1/mount-points/${id}/files?folder=${at}`)'],
  passes: ['apiFetch(`/api/v1/mount-points/${id}/files/${path}`)'],
})

defineFence({
  ...TREE,
  name: "My Photos' listing fetched",
  find: /\/api\/v1\/photos\?(?!action=)/,
  allowed: { [SOURCE]: { reason: 'the request the browser makes', matches: 1 } },
  catches: ['apiFetch(`/api/v1/photos?limit=60&offset=0`)'],
  passes: ["apiFetch('/api/v1/photos?action=albums')"],
})

defineFence({
  ...TREE,
  name: "a character's Avatar Rolls fetched",
  // With nothing after it but a query: the listing, not one roll's action.
  find: /\/avatar-rolls(?=[`'"?])/,
  allowed: {
    [SOURCE]: { reason: 'the request the browser makes', matches: 1 },
    'lib/api/contract/resources/characters.ts': { reason: 'declares the route and fetches nothing', matches: 1 },
  },
  catches: ['apiFetch(`/api/v1/characters/${id}/avatar-rolls?limit=200`)'],
  passes: ['apiFetch(`/api/v1/characters/${id}/avatar-rolls/${fileId}`)'],
})

defineFence({
  ...TREE,
  name: 'the key of a photos listing',
  find: /queryKeys\.photos\.list\(/,
  allowed: { [SOURCE]: { reason: 'the request the browser makes', matches: 1 } },
  catches: ["const key = queryKeys.photos.list({ album: '', q })"],
  passes: ['const key = queryKeys.photos.all'],
})
