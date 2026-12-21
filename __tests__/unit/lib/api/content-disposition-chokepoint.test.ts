/**
 * One `Content-Disposition` builder (#165).
 *
 * A hand-built `filename="${name}"` breaks on a `"` in the name and throws on
 * any character above U+00FF (a header value must be a ByteString), which the
 * surrounding catch turns into a 500. `buildContentDisposition`
 * (`lib/api/content-disposition.ts`) quotes, escapes and adds the RFC 5987
 * `filename*` form; every route that names a download calls it.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const SCAN_DIRS = ['app', 'server', 'lib']
const BUILDER = 'lib/api/content-disposition.ts'

describe('Content-Disposition chokepoint', () => {
  it('no server file spells a filename= header by hand', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: SCAN_DIRS, includeTests: true })) {
      if (rel === BUILDER) continue
      text.split('\n').forEach((line, i) => {
        if (/(attachment|inline);\s*filename=/.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
