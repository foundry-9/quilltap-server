/**
 * One shape for API error bodies, and one reader of them
 * (refactor-4-17-api-contract.md §5.8, S9.P7).
 *
 * - A route answers a failure only through `errorResponse` /
 *   `categoryErrorResponse` (`lib/api/responses.ts`), so every body is an
 *   `ErrorResponse` (`lib/api/contract/errors.ts`): `error` the sentence, or a
 *   category label with the sentence in `message`. A hand-built
 *   `NextResponse.json({ error …` (or `Response.json`, or a
 *   `JSON.stringify({ error …` handed to a response) anywhere in `app/api/`
 *   or `lib/` fails here, whitespace and line breaks included.
 * - The web client reads a body only through `errorSentence` (message, else
 *   error): `apiErrorMessage` in `lib/query/fetcher.ts` and `fetchJson` in
 *   `lib/fetch-helpers.ts` call it, and no other read of `.error` or
 *   `.message` appears there. Reading an `Error` object's own `message`
 *   (`err instanceof Error ? err.message : …`) is not a body read.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RESPONSES = 'lib/api/responses.ts'

/** A response built around an object literal whose first key is `error`. */
const HAND_BUILT_BODY = [
  /\b(?:Next)?Response\.json\(\s*\{\s*error\b/g,
  /new\s+(?:Next)?Response\(\s*JSON\.stringify\(\s*\{\s*error\b/g,
]

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

describe('API error bodies have one door', () => {
  const files = readSourceFiles({ roots: ['app/api', 'lib'] })

  it('scans the routes and the route factories', () => {
    const rels = files.map((f) => f.rel)
    expect(rels).toEqual(expect.arrayContaining([
      RESPONSES,
      'lib/api/middleware/context.ts',
      'lib/profiles/routes/descriptors.ts',
      'app/api/plugin-routes/[...path]/route.ts',
      'app/api/v1/mount-points/route.ts',
    ]))
  })

  it('no file builds an error body by hand', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      if (rel === RESPONSES) continue
      const code = stripComments(text)
      for (const re of HAND_BUILT_BODY) {
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(code)) !== null) offenders.push(`${rel}:${lineOf(code, m.index)}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('catches a hand-built body across lines', () => {
    const planted = 'return NextResponse.json(\n  {\n    error: "Nope",\n  },\n  { status: 400 },\n)'
    expect(HAND_BUILT_BODY.some((re) => new RegExp(re.source).test(planted))).toBe(true)
  })
})

describe('the web client reads an error body one way', () => {
  const READERS = readSourceFiles({ roots: ['lib/query', 'lib/fetch-helpers.ts'] })

  /** `.error`, `['error']`, a destructured `error`, and the same for `message`, except an `Error`'s own `message`. */
  function bodyReads(rel: string, text: string): string[] {
    const found: string[] = []
    stripComments(text).split('\n').forEach((line, i) => {
      const reads =
        /\.error\b|\[\s*['"`](error|message)['"`]\s*\]/.test(line) ||
        /\b(const|let|var)\s*\{[^}]*\b(error|message)\b[^}]*\}\s*=/.test(line) ||
        (/\.message\b/.test(line) && !/\binstanceof Error\b/.test(line))
      if (reads) found.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
    return found
  }

  it('scans both readers', () => {
    expect(READERS.map((f) => f.rel)).toEqual(expect.arrayContaining(['lib/query/fetcher.ts', 'lib/fetch-helpers.ts']))
  })

  it('reads .error and .message only through errorSentence', () => {
    expect(READERS.flatMap(({ rel, text }) => bodyReads(rel, text))).toEqual([])
  })

  it('both readers call errorSentence', () => {
    for (const rel of ['lib/query/fetcher.ts', 'lib/fetch-helpers.ts']) {
      const file = READERS.find((f) => f.rel === rel)
      expect(file && /\berrorSentence\(/.test(stripComments(file.text))).toBe(true)
    }
  })

  it('catches a second reader', () => {
    expect(bodyReads('planted.ts', 'const sentence = body.message || body.error')).toHaveLength(1)
    expect(bodyReads('planted.ts', "return info['error']")).toHaveLength(1)
    expect(bodyReads('planted.ts', 'const { error } = await res.json()')).toHaveLength(1)
    expect(bodyReads('planted.ts', 'if (err instanceof Error) return err.message')).toEqual([])
  })
})
