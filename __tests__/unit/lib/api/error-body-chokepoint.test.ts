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
 *
 * That each reader answers the sentence `errorSentence` picks is held by
 * `api-error-message.test.ts` and `fetch-helpers.test.ts`.
 */

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

/** Each line the test holds for, as a hit. */
function linesWhere(file: FenceFile, holds: (line: string) => boolean): Hit[] {
  const hits: Hit[] = []
  let start = 0
  for (const line of file.code.split('\n')) {
    if (holds(line)) hits.push(hitAt(file, start, line.length))
    start += line.length + 1
  }
  return hits
}

defineFence({
  name: 'API error bodies built by hand',
  door: 'errorResponse or categoryErrorResponse (lib/api/responses.ts)',
  roots: ['server/routes', 'lib'],
  sees: [
    'lib/api/responses.ts',
    'lib/api/middleware/context.ts',
    'lib/profiles/routes/descriptors.ts',
    'server/routes/plugin-routes/[...path]/route.ts',
    'server/routes/v1/mount-points/route.ts',
  ],
  // A response built around an object literal whose first key is `error`.
  find: [/\bResponse\.json\(\s*\{\s*error\b/, /new\s+Response\(\s*JSON\.stringify\(\s*\{\s*error\b/],
  catches: [
    'return Response.json(\n  {\n    error: "Nope",\n  },\n  { status: 400 },\n)',
    "return new Response(JSON.stringify({ error: 'Nope' }), { status: 400 })",
  ],
  passes: ["return errorResponse('Nope', 400)", 'return Response.json({ items })'],
})

defineFence({
  name: 'an error body read by hand in the shared readers',
  door: 'errorSentence (lib/api/contract/errors.ts)',
  roots: ['lib/query', 'lib/fetch-helpers.ts'],
  sees: ['lib/query/fetcher.ts', 'lib/fetch-helpers.ts'],
  // `.error`, `['error']`, a destructured `error`, and the same for `message`, except an `Error`'s own `message`.
  find: (file) =>
    linesWhere(
      file,
      (line) =>
        /\.error\b|\[\s*['"`](error|message)['"`]\s*\]/.test(line) ||
        /\b(const|let|var)\s*\{[^}]*\b(error|message)\b[^}]*\}\s*=/.test(line) ||
        (/\.message\b/.test(line) && !/\binstanceof Error\b/.test(line)),
    ),
  catches: [
    'const sentence = body.message || body.error',
    "return info['error']",
    'const { error } = await res.json()',
    'return err.message',
  ],
  passes: ['if (err instanceof Error) return err.message', 'return errorSentence(err.info) ?? fallback'],
})

defineFence({
  name: 'an error body read by hand in the Angular app',
  door: 'apiErrorMessage (lib/query/fetcher.ts)',
  roots: ['web/src'],
  sees: ['web/src/app/app.ts'],
  // A read of `error` or `message` that can only be of a parsed error body.
  find: [
    /\.json\(\)\s*\)?\s*[?!]?\.\s*(error|message)\b/,
    /\binfo\s*[?!]?\.\s*(error|message)\b/,
    /\b(?:body|errorBody|responseBody|json)\s*[?!]?\.\s*(error|message)\b/,
    /\b(?:body|errorBody|responseBody|json|info)\s*\[\s*['"`](error|message)['"`]\s*\]/,
    /\{[^}]*\b(error|message)\b[^}]*\}\s*=\s*(?:await\s+)?[\w.]+\.json\(/,
  ],
  catches: [
    'const why = (await res.json()).error',
    'const { message } = await response.json()',
    "this.failure.set(err.info?.message ?? 'Failed')",
    "toast(body.error || 'Failed')",
    "const why = info['error']",
  ],
  passes: [
    "apiErrorMessage(this.status.error(), 'The server would not say.')",
    'if (err instanceof Error) return err.message',
    'const text = row.message.content',
  ],
})
