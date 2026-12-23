/**
 * A caught error's own message never goes into an answer as it is: it can name
 * a file by its place on the server's disk. A route says what failed with
 * `serverFailure(sentence, error)`, or tells the reason through
 * `publicErrorMessage(error, …)` (`lib/public-error-text.ts`).
 * `errorResponse` takes paths out of every 5xx body whatever it is given; this
 * keeps the routes from leaning on that.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const HELPERS = /\b(serverError|errorResponse|categoryErrorResponse|badRequest|conflict)\(/g

/** Raw text of a caught value, in any answer. */
const RAW = /\bgetErrorMessage\(|\bString\(\s*(?:e|err|error)\s*\)|\.stack\b|\bdetails:\s*(?:e|err|error)\b(?!\.)/
/** In a 500, also a message read off an error, or put in a variable first. */
const RAW_IN_500 = /\b(?:e|err|error)\.message\b|^\s*(?:message|errorMessage|errorMsg|msg|reason)\s*$|\$\{\s*(?:message|errorMessage|errorMsg|msg|reason)\s*\}/

/** `file: argument text` — each a check that throws only sentences written for the person who sent the file. */
const WRITTEN_FOR_THE_READER = new Set([
  'server/routes/v1/brahma-console/route.ts: getErrorMessage(error)', // validateChatFile
  'server/routes/v1/calliope/route.ts: getErrorMessage(error)', // validateChatFile
  "lib/mount-index/item-images-route.ts: getErrorMessage(error, 'Invalid image')", // validateImageFile
])

/** The text between a call's parentheses. */
function argumentsAt(code: string, open: number): string {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++
    else if (code[i] === ')' && --depth === 0) return code.slice(open + 1, i)
  }
  return code.slice(open + 1)
}

function rawAnswers(rel: string, text: string): string[] {
  const code = stripComments(text)
  const found: string[] = []
  for (const match of code.matchAll(HELPERS)) {
    const args = argumentsAt(code, match.index + match[0].length - 1).trim()
    const raw = RAW.test(args) || (match[1] === 'serverError' && RAW_IN_500.test(args))
    if (raw && !WRITTEN_FOR_THE_READER.has(`${rel}: ${args}`)) {
      found.push(`${rel}:${code.slice(0, match.index).split('\n').length}: ${match[1]}(${args})`)
    }
  }
  return found
}

/** A caught error's own message put in a report's list of what went wrong. */
function rawReports(rel: string, text: string): string[] {
  const code = stripComments(text)
  const found: string[] = []
  for (const match of code.matchAll(/\b(?:warnings|errors|failures|unread)\.push\(/g)) {
    const args = argumentsAt(code, match.index + match[0].length - 1)
    if (/\bgetErrorMessage\(|\$\{\s*(?:msg|errorMsg|errorMessage)\s*\}|:\s*(?:msg|errorMsg|errorMessage)\b/.test(args)) {
      found.push(`${rel}:${code.slice(0, match.index).split('\n').length}: ${args.trim()}`)
    }
  }
  return found
}

describe('raw error text stays out of answers', () => {
  const files = readSourceFiles({ roots: ['server', 'lib'], exclude: ['lib/api/responses.ts', 'lib/cli-core'] })

  it('scans the routes and what they are built from', () => {
    expect(files.map((f) => f.rel)).toEqual(expect.arrayContaining([
      'lib/api/store-admin-failure.ts',
      'lib/documents/operator-doc-http.ts',
      'lib/profiles/routes/descriptors.ts',
      'server/routes/v1/documents/route.ts',
    ]))
  })

  it('no answer is given a caught error’s own message', () => {
    expect(files.flatMap(({ rel, text }) => rawAnswers(rel, text))).toEqual([])
  })

  it('no report a 200 carries is given one either: restore, import, scan, conversion, sync, stray files, tools', () => {
    const reports = readSourceFiles({
      roots: ['lib/backup', 'lib/import', 'lib/mount-index', 'lib/files', 'lib/characters', 'lib/pascal/custom-tools.ts', 'lib/pascal/tool-preset-pool.ts'],
    })
    expect(reports.length).toBeGreaterThan(50)
    expect(reports.flatMap(({ rel, text }) => rawReports(rel, text))).toEqual([])
    expect(rawReports('planted.ts', 'warnings.push(\n  `Failed: ${getErrorMessage(error)}`,\n)')).toHaveLength(1)
    expect(rawReports('planted.ts', 'result.errors.push(`Failed: ${msg}`)')).toHaveLength(1)
    expect(rawReports('planted.ts', 'warnings.push(`Failed: ${publicErrorMessage(error)}`)')).toEqual([])
  })

  it('catches a planted one, and lets the doors through', () => {
    for (const planted of [
      "return serverError(getErrorMessage(error, 'Failed'))",
      'return serverError(error.message)',
      'return serverError(message)',
      'return serverError(`Failed to read: ${message}`)',
      'return badRequest(\n  `No: ${getErrorMessage(err)}`\n)',
      "return errorResponse('Failed', 500, { details: String(error) })",
    ]) expect(rawAnswers('planted.ts', planted)).toHaveLength(1)
    for (const fine of [
      "return serverError(publicErrorMessage(error, 'Failed'))",
      "return serverFailure('Failed to read', error)",
      "return serverError('Failed to send the message')",
      'return badRequest(error.message)',
    ]) expect(rawAnswers('planted.ts', fine)).toEqual([])
  })
})
