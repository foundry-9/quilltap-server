/**
 * Every stream the server answers a request with is a run the lock can stop
 * ("A lock stops what it finds running" in docs/developer/rules/api-and-security.md).
 *
 * A request let in before the lock keeps its stream after it, so the function
 * that makes a streamed body registers it with `lib/process/stoppable-runs.ts`
 * (`runStoppable`, `openStoppable`, `runWithTurnControl`, which calls the
 * first, or `runSwipeRegeneration`, which calls the third). Checked per stream: each place one is made is judged by the
 * outermost function around it, so a second, unregistered stream in a file that
 * registers another is still caught. A stream that is not a run is listed by
 * file and function, with the reason.
 */

import ts from 'typescript'

import { readSourceFiles } from '../../helpers/source-tree'

const NOT_A_RUN: Record<string, string> = {
  'lib/characters/archive-service.ts#bufferToByteStream': 'wraps a buffer already in memory for the NDJSON reader',
  'lib/import/ndjson-reader.ts#peekFormat': 'puts peeked bytes back in front of an uploaded body',
  'server/http/compression.ts#compressResponse': 'compresses another stream, and ends when it does',
  'server/http/compression.ts#replay': 'puts peeked bytes back in front of the stream being compressed',
  'server/http/static.ts#serveFile': "the UI's own built files, the same for everyone; the unlock screen is one",
}

const REGISTERS = new Set(['runStoppable', 'openStoppable', 'runWithTurnControl', 'runSwipeRegeneration'])

/** What makes a streamed body: `null` for anything else. */
function streamMade(node: ts.Node): string | null {
  if (ts.isNewExpression(node) && /^(?:ReadableStream|TransformStream|CompressionStream)$/.test(node.expression.getText())) {
    return node.expression.getText()
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const owner = node.expression.expression.getText()
    const method = node.expression.name.text
    if (method === 'pipeThrough') return 'pipeThrough'
    if ((owner === 'Readable' && method === 'toWeb') || (owner === 'ReadableStream' && method === 'from')) return `${owner}.${method}`
  }
  // A node stream handed to a Response as it is.
  if (ts.isNewExpression(node) && node.expression.getText() === 'Response') {
    const body = node.arguments?.[0]?.getText() ?? ''
    if (/createReadStream\(|Readable\.from\(/.test(body)) return 'Response(node stream)'
  }
  return null
}

function nameOf(fn: ts.Node): string {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText()
  for (let p = fn.parent; p; p = p.parent) if (ts.isVariableDeclaration(p)) return p.name.getText()
  return '(anonymous)'
}

function streamsIn(rel: string, text: string): Array<{ at: string; key: string; registered: boolean }> {
  if (!/Stream|pipeThrough|toWeb/.test(text)) return []
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const found: Array<{ at: string; key: string; registered: boolean }> = []
  const visit = (node: ts.Node): void => {
    if (streamMade(node)) {
      let outer: ts.Node = source
      for (let p = node.parent; p; p = p.parent) if (ts.isFunctionLike(p)) outer = p
      let registered = false
      const look = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && REGISTERS.has(n.expression.text)) registered = true
        else ts.forEachChild(n, look)
      }
      look(outer)
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      found.push({ at: `${rel}:${line}`, key: `${rel}#${nameOf(outer)}`, registered })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

const streams = readSourceFiles({ roots: ['lib', 'server'], exclude: ['lib/ui/'] })
  .flatMap(({ rel, text }) => streamsIn(rel, text))

it('tells a registered stream from a bare one beside it', () => {
  const text = `
    export function good() { return new ReadableStream({ start: () => runStoppable('x', go) }) }
    export function bad() { return new Response(Readable.toWeb(fs.createReadStream(p))) }
    export const worse = handler(async () => new Response(fs.createReadStream(p)))`
  expect(streamsIn('a.ts', text).map(({ key, registered }) => [key, registered])).toEqual([
    ['a.ts#good', true],
    ['a.ts#bad', false],
    ['a.ts#bad', false],
    ['a.ts#worse', false],
  ])
})

it('every stream a response is made of registers with the lock, or says why not', () => {
  expect(streams.length).toBeGreaterThan(10)
  expect(streams.filter((s) => !s.registered && !(s.key in NOT_A_RUN)).map((s) => `${s.at} (${s.key})`)).toEqual([])
})

it('no listed stream is gone, or has come to register', () => {
  const bare = new Set(streams.filter((s) => !s.registered).map((s) => s.key))
  expect(Object.keys(NOT_A_RUN).filter((key) => !bare.has(key))).toEqual([])
})

it('turn control registers the Salon streams', () => {
  const [turnControl] = readSourceFiles({ roots: ['lib/chat/turn-control.ts'] })
  expect(turnControl.text).toMatch(/\brunStoppable\(/)
})
