/**
 * A caught error's own message never goes into an answer as it is: it can name
 * a file by its place on the server's disk. A route says what failed with
 * `serverFailure(sentence, error)`, or tells the reason through
 * `publicErrorMessage(error, …)` (`lib/public-error-text.ts`). A report a 200
 * carries, a failure stored on a row, and a tool's failure text (`toolFailureText`,
 * `lib/tool-failure.ts`) are held the same way.
 *
 * `errorResponse` and the tool executor clean what they are handed besides;
 * this keeps the code from leaning on that. The reading is done by
 * `__tests__/helpers/raw-error-text.ts`, and the planted cases below prove it.
 */

import { rawErrorText } from '../../../helpers/raw-error-text'
import { readSourceFiles } from '../../../helpers/source-tree'

/** Files whose raw text is allowed, each with why. */
const FOR_THE_COMMAND_LINE_TOO =
  'shared with the command line, whose reader is at the disk; the theme routes clean what they send (`lib/themes/drafts/api-errors.ts`, `themes/route.ts`)'
const ALLOWED: Record<string, string> = {
  'lib/themes/bundle-archive.ts': FOR_THE_COMMAND_LINE_TOO,
  'lib/themes/convert-fonts.ts': FOR_THE_COMMAND_LINE_TOO,
  'lib/themes/convert-images.ts': FOR_THE_COMMAND_LINE_TOO,
  'lib/themes/theme-bundle.ts': FOR_THE_COMMAND_LINE_TOO,
}

const caughtWith = (body: string) => `async function f() { try { await g() } catch (error) { ${body} } }`

describe('raw error text stays out of answers', () => {
  it('no answer, report or stored failure in server/ or lib/ is given a caught error’s own words', () => {
    const files = readSourceFiles({ roots: ['server', 'lib'], exclude: ['lib/cli-core', 'lib/ui'] })
    expect(files.length).toBeGreaterThan(1000)
    const found = files
      .filter(({ rel, text }) => !(rel in ALLOWED) && /catch|getErrorMessage/.test(text))
      .flatMap(({ rel, text }) => rawErrorText(rel, text, { reports: true }))
    expect(found).toEqual([])
  })

  it('no tool handler builds its answer from one: a model reads it and the transcript keeps it', () => {
    const files = readSourceFiles({ roots: ['lib/tools/handlers', 'lib/research', 'lib/chat/tool-executor.ts'] })
    expect(files.length).toBeGreaterThan(40)
    expect(files.flatMap(({ rel, text }) => rawErrorText(rel, text, { reports: true, tool: true }))).toEqual([])
  })

  it('every file allowed still needs it', () => {
    const needed = readSourceFiles({ roots: Object.keys(ALLOWED).length > 0 ? Object.keys(ALLOWED) : ['lib/public-error-text.ts'] })
      .filter(({ rel, text }) => rel in ALLOWED && rawErrorText(rel, text, { reports: true }).length > 0)
      .map((f) => f.rel)
    expect(needed.sort()).toEqual(Object.keys(ALLOWED).sort())
  })
})

describe('the reader catches each planted answer', () => {
  it.each([
    'return serverError(getErrorMessage(error))',
    "return serverError(getErrorMessage(error, 'Failed'))",
    'return serverError(error.message)',
    'return errorResponse(error.message, 500)',
    'return errorResponse((error as Error).message, 400)',
    'return badRequest(`No: ${getErrorMessage(error)}`)',
    'return badRequest(`No: ${error}`)',
    'return serverError(String(error))',
    'return serverError(error.toString())',
    "return errorResponse('Failed', 500, { details: String(error) })",
    "return errorResponse('Failed', 500, { extra: { stack: error.stack } })",
    'const message = getErrorMessage(error); return serverError(message)',
    'const why = error.message; return badRequest(why)',
    'const why = error instanceof Error ? error.message : "x"; return conflict(why)',
    'const why = getErrorMessage(error); const all = `Failed: ${why}`; return serverError(all)',
    'let why; why = getErrorMessage(error); return serverError(why)',
    'if (error instanceof Error) return serverError(error.message)',
    'return Response.json({ error: getErrorMessage(error) }, { status: 500 })',
    'const message = getErrorMessage(error); return Response.json({ message })',
    'return successResponse({ ok: false, reason: error.message })',
    'return errorResponse(\n  "Failed: " + getErrorMessage(error),\n  500,\n)',
  ])('%s', (body) => {
    expect(rawErrorText('planted.ts', caughtWith(body))).toHaveLength(1)
  })

  it('and one caught by a promise', () => {
    expect(rawErrorText('planted.ts', 'const r = () => g().catch((err) => serverError(err.message))')).toHaveLength(1)
  })

  it.each([
    'warnings.push(getErrorMessage(error))',
    'warnings.push(\n  `Failed: ${getErrorMessage(error)}`,\n)',
    'const message = getErrorMessage(error); warnings.push(message)',
    'result.errors.push(error.message)',
    'result.errors.push({ path, error: error.message })',
    'const msg = getErrorMessage(error); outcome.failures.push({ msg })',
    'await repos.docMountPoints.updateScanStatus(id, "error", getErrorMessage(error))',
    'const msg = getErrorMessage(error); await links.update(id, { conversionError: msg })',
  ])('in a report: %s', (body) => {
    expect(rawErrorText('planted.ts', caughtWith(body), { reports: true })).toHaveLength(1)
  })

  it.each([
    'return { success: false, error: getErrorMessage(error) }',
    'return { success: false, error: error.message }',
    'return { success: false, error: String(error) }',
    'return { success: false, error: `Failed: ${error}` }',
    'const error_ = error.message; return { success: false, reason: error_ }',
    'const message = String(error); return { success: false, message }',
    'const why = getErrorMessage(error); return fail(why)',
  ])('in a tool: %s', (body) => {
    expect(rawErrorText('planted.ts', caughtWith(body), { tool: true })).toHaveLength(1)
  })

  it.each([
    "return serverError(publicErrorMessage(error, 'Failed'))",
    "return serverFailure('Failed to read', error)",
    'const message = publicErrorMessage(error); return serverError(message)',
    'if (error instanceof StoreAdminError) return errorResponse(error.message, 409)',
    'if (!(error instanceof StoreAdminError)) throw error; return badRequest(error.message)',
    'if (error instanceof AError || error instanceof BError) { return badRequest(error.message) }',
    "logger.error('Failed', { error: getErrorMessage(error) }); return serverError('Failed')",
    'const message = getErrorMessage(error); if (message.includes("x")) return notFound("Thing"); return serverError("Failed")',
    "return { success: false, error: toolFailureText(error, 'x') }",
    "warnings.push(`Failed: ${publicErrorMessage(error)}`)",
  ])('and lets through: %s', (body) => {
    expect(rawErrorText('planted.ts', caughtWith(body), { reports: true, tool: !body.includes('const message = getErrorMessage') })).toEqual([])
  })
})
