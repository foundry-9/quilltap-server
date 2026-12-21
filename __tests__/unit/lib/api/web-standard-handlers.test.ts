/**
 * Handlers are web-standard (5.0 spec 1, §5.3).
 *
 * A route handler takes a `Request` and answers a `Response`. The request's
 * URL is read through `requestUrl` (`lib/api/request-url.ts`), never through
 * Next's `request.nextUrl`, and nothing imports `next/server` but `proxy.ts`,
 * which leaves in the flip phase (V3).
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

/** `proxy.ts` is the one file that still speaks Next's middleware API until V3 deletes it. */
const ALLOWED = ['proxy.ts']

/** This file names the patterns it forbids. */
const SELF = '__tests__/unit/lib/api/web-standard-handlers.test.ts'

const NEXT_SERVER = /['"`]next\/server['"`]/g
const NEXT_URL = /\.nextUrl\b/g

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

function offenders(files: ReturnType<typeof readSourceFiles>, re: RegExp): string[] {
  const found: string[] = []
  for (const { rel, text } of files) {
    if (ALLOWED.includes(rel) || rel === SELF) continue
    const code = stripComments(text)
    const pattern = new RegExp(re.source, re.flags)
    let m: RegExpExecArray | null
    while ((m = pattern.exec(code)) !== null) found.push(`${rel}:${lineOf(code, m.index)}`)
  }
  return found
}

describe('handlers are web-standard', () => {
  const files = readSourceFiles({ roots: ['.'], includeTests: true })

  it('scans the routes, the library, the tests and the root files', () => {
    const rels = files.map((f) => f.rel)
    expect(rels).toEqual(expect.arrayContaining([
      'proxy.ts',
      'jest.setup.ts',
      'lib/api/responses.ts',
      'lib/api/request-url.ts',
      'app/api/v1/mount-points/route.ts',
    ]))
  })

  it('nothing imports next/server outside proxy.ts', () => {
    expect(offenders(files, NEXT_SERVER)).toEqual([])
  })

  it('nothing reads request.nextUrl outside proxy.ts', () => {
    expect(offenders(files, NEXT_URL)).toEqual([])
  })

  it('the patterns catch what they are meant to', () => {
    expect(NEXT_SERVER.test("import { NextRequest } from 'next/server';")).toBe(true)
    NEXT_SERVER.lastIndex = 0
    expect(NEXT_URL.test('const { searchParams } = req.nextUrl;')).toBe(true)
    NEXT_URL.lastIndex = 0
  })
})
