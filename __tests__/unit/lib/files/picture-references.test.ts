/** How a text names a stored picture: `pictureReferencesIn`, shared by the chat gallery and a character's delete. */

import { buildMountBlobUrl } from '@/lib/files/mount-file-url'
import { pictureReferencesIn } from '@/lib/files/picture-references'

it.each([
  ['a file by its id', '![a](/api/v1/files/abc-1?action=thumbnail)', [{ kind: 'file', id: 'abc-1' }]],
  ['a file, with brackets in the words for it', '![a [fern] leaf](/api/v1/files/abc-1)', [{ kind: 'file', id: 'abc-1' }]],
  ['a file, with an open bracket in the words for it', '![a [fern](/api/v1/files/abc-1)', [{ kind: 'file', id: 'abc-1' }]],
  ['a file, its address in angle brackets', '![a](</api/v1/files/abc-1>) ![b](<images/history/a fern.webp> "Fern")', [{ kind: 'file', id: 'abc-1' }, { kind: 'relative', relativePath: 'images/history/a fern.webp' }]],
  ['a relative path', '![a](images/history/fern.webp "Fern")', [{ kind: 'relative', relativePath: 'images/history/fern.webp' }]],
  ['another place in the app, and no picture', '![a](/salon) ![b](notes.md)', [{ kind: 'unknown' }, { kind: 'unknown' }]],
  ['an address outside the app', '![a](https://example.com/fern.webp) ![b](data:image/png;base64,AA)', []],
  ['an address that is no picture', 'See [it](/api/v1/files/abc-1) at /api/v1/files/abc-1', []],
])('%s', (_what, text, expected) => {
  expect(pictureReferencesIn(text)).toEqual(expected)
})

it.each(['tool/fern (2).webp', 'tool/Fern #3 & more?.webp', 'tool/50% fern.webp'])('a place in a store as the app writes it: %s', (relativePath) => {
  expect(pictureReferencesIn(`Look: ![it](${buildMountBlobUrl('store-1', relativePath)}).`)).toEqual([{ kind: 'blob', mountPointId: 'store-1', relativePath }])
})
