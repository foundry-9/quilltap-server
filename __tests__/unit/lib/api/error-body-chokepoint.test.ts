/**
 * One shape for API error bodies, and one reader of them
 * (refactor-4-17-api-contract.md §5.8, S9.P7).
 *
 * - A route answers a failure only through `errorResponse` /
 *   `categoryErrorResponse` (`lib/api/responses.ts`), so every body is an
 *   `ErrorResponse` (`lib/api/contract/errors.ts`): `error` the sentence, or a
 *   category label with the sentence in `message`. A hand-built
 *   `Response.json({ error …` (or a
 *   `JSON.stringify({ error …` handed to a response) anywhere in `server/routes/`
 *   or `lib/` fails here, whitespace and line breaks included.
 * - The web client reads a body only through `errorSentence` (message, else
 *   error): `apiErrorMessage` in `lib/query/fetcher.ts` and `fetchJson` in
 *   `lib/fetch-helpers.ts` call it, and no other read of `.error` or
 *   `.message` appears there. Reading an `Error` object's own `message`
 *   (`err instanceof Error ? err.message : …`) is not a body read.
 * - The Angular app (`web/src/`; 5.0 port, spec 2 §5.8) reads a body the same
 *   one way. A whole app cannot be held to "no `.error` or `.message`
 *   anywhere" (`query.error()` is TanStack's, and a chat row has a
 *   `message`), so there the fence is on the reads that can only be of an
 *   error body: a property of a parsed response (`(await res.json()).error`,
 *   a destructured `{ error } = await res.json()`), of `ApiFetchError`'s
 *   `info`, or of a variable named for a body.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RESPONSES = 'lib/api/responses.ts'

/** A response built around an object literal whose first key is `error`. */
const HAND_BUILT_BODY = [
  /\bResponse\.json\(\s*\{\s*error\b/g,
  /new\s+Response\(\s*JSON\.stringify\(\s*\{\s*error\b/g,
]

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

describe('API error bodies have one door', () => {
  const files = readSourceFiles({ roots: ['server/routes', 'lib'] })

  it('scans the routes and the route factories', () => {
    const rels = files.map((f) => f.rel)
    expect(rels).toEqual(expect.arrayContaining([
      RESPONSES,
      'lib/api/middleware/context.ts',
      'lib/profiles/routes/descriptors.ts',
      'server/routes/plugin-routes/[...path]/route.ts',
      'server/routes/v1/mount-points/route.ts',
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
    const planted = 'return Response.json(\n  {\n    error: "Nope",\n  },\n  { status: 400 },\n)'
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

describe('the Angular app reads an error body one way', () => {
  const WEB = readSourceFiles({ roots: ['web/src'] })

  /** A read of `error` or `message` that can only be of a parsed error body. */
  const BODY_READ = [
    /\.json\(\)\s*\)?\s*[?!]?\.\s*(error|message)\b/,
    /\binfo\s*[?!]?\.\s*(error|message)\b/,
    /\b(?:body|errorBody|responseBody|json)\s*[?!]?\.\s*(error|message)\b/,
    /\b(?:body|errorBody|responseBody|json|info)\s*\[\s*['"`](error|message)['"`]\s*\]/,
    /\{[^}]*\b(error|message)\b[^}]*\}\s*=\s*(?:await\s+)?[\w.]+\.json\(/,
  ]

  function webBodyReads(rel: string, text: string): string[] {
    const found: string[] = []
    stripComments(text).split('\n').forEach((line, i) => {
      if (BODY_READ.some((re) => re.test(line))) found.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
    return found
  }

  it('scans the app', () => {
    expect(WEB.map((f) => f.rel)).toContain('web/src/app/app.ts')
  })

  it('no file under web/src/ reads an error body by hand: a failure is worded by apiErrorMessage', () => {
    expect(WEB.flatMap(({ rel, text }) => webBodyReads(rel, text))).toEqual([])
  })

  it('catches a planted read, and lets the ordinary ones through', () => {
    expect(webBodyReads('web/src/app/planted.ts', 'const why = (await res.json()).error')).toHaveLength(1)
    expect(webBodyReads('web/src/app/planted.ts', 'const { message } = await response.json()')).toHaveLength(1)
    expect(webBodyReads('web/src/app/planted.ts', "this.failure.set(err.info?.message ?? 'Failed')")).toHaveLength(1)
    expect(webBodyReads('web/src/app/planted.ts', "toast(body.error || 'Failed')")).toHaveLength(1)
    expect(webBodyReads('web/src/app/planted.ts', "const why = info['error']")).toHaveLength(1)
    expect(webBodyReads('web/src/app/planted.ts', "apiErrorMessage(this.status.error(), 'The server would not say.')")).toEqual([])
    expect(webBodyReads('web/src/app/planted.ts', 'if (err instanceof Error) return err.message')).toEqual([])
    expect(webBodyReads('web/src/app/planted.ts', 'const text = row.message.content')).toEqual([])
  })
})
