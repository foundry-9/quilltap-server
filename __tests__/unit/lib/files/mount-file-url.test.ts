/**
 * One door for store-file URLs (`lib/files/mount-file-url.ts`).
 *
 * A `/api/v1/mount-points/<id>/{files,blobs}/<path>` URL is built only there,
 * each path segment encoded with `encodeURIComponent`. A hand-built URL with
 * `encodeURI` leaves `#` and `?` alone, so a picture named `Trip #2.webp`
 * was requested as `Trip ` with a fragment and answered 404.
 */

import { buildMountBlobUrl, buildMountFileItemUrl, buildMountFileRawUrl } from '@/lib/files/mount-file-url'
import { readSourceFiles } from '../../../helpers/source-tree'

const DOOR = 'lib/files/mount-file-url.ts'
const BASE = 'http://localhost:3000'

/** What the route's catch-all receives: the path after the prefix, decoded per segment. */
function servedPath(url: string, route: 'blobs' | 'files'): string {
  const parsed = new URL(url, BASE)
  const prefix = `/api/v1/mount-points/mp-1/${route}/`
  expect(parsed.pathname.startsWith(prefix)).toBe(true)
  expect(parsed.hash).toBe('')
  return parsed.pathname.slice(prefix.length).split('/').map(decodeURIComponent).join('/')
}

describe('store-file URLs', () => {
  it.each(['photos/Trip #2.webp', 'Maps/Chapter ?3.png', 'notes/50% & more.md', 'a/b c/d.txt'])(
    'round-trips %j through the blob and item routes',
    (relativePath) => {
      expect(servedPath(buildMountBlobUrl('mp-1', relativePath), 'blobs')).toBe(relativePath)
      expect(servedPath(buildMountFileItemUrl('mp-1', relativePath), 'files')).toBe(relativePath)
    },
  )

  it('keeps the raw flag as a query, not part of the path', () => {
    const parsed = new URL(buildMountFileRawUrl('mp-1', 'Trip #2.webp'), BASE)
    expect(parsed.searchParams.get('raw')).toBe('1')
    expect(parsed.pathname.endsWith('/Trip%20%232.webp')).toBe(true)
  })

  it('no file but the door builds a mount-points files/blobs URL or uses encodeURI', () => {
    const HAND_BUILT = /mount-points\/\$\{[^}]+\}\/(blobs|files)\//
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: ['app', 'server', 'components', 'hooks', 'lib'] })) {
      if (rel === DOOR) continue
      text.split('\n').forEach((line, i) => {
        if (HAND_BUILT.test(line) || /\bencodeURI\(/.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
