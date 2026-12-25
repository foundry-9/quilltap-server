/**
 * How `server/main.ts` reaches the request path
 * (docs/developer/features/v5-0-server.md §5.7).
 *
 * `main.ts` is evaluated once per process and keeps what it imports
 * statically for the life of the process. In development a saved change is
 * served by the next request only because `main.ts` imports `server/app.ts`
 * again for every request, through one function (`loadApp`), and the
 * WebSocket handlers again on every upgrade, each a dynamic import that Vite's
 * module runner answers with the current code. A static import of any of them
 * would pin the copy `main.ts` started with.
 */

import fs from 'fs'
import path from 'path'

import ts from 'typescript'

const MAIN = path.join(process.cwd(), 'server', 'main.ts')
const source = fs.readFileSync(MAIN, 'utf8')
const sf = ts.createSourceFile('server/main.ts', source, ts.ScriptTarget.Latest, true)

interface Import {
  specifier: string
  typeOnly: boolean
  dynamic: boolean
}

function imports(): Import[] {
  const found: Import[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: !!node.importClause?.isTypeOnly, dynamic: false })
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false, dynamic: true })
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push({ specifier: node.argument.literal.text, typeOnly: true, dynamic: false })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

const REQUEST_PATH = ['./app', '../lib/terminal/ws', '../lib/realtime/ws', '@/lib/terminal/ws', '@/lib/realtime/ws']

describe('server/main.ts reaches the request path through dynamic imports only', () => {
  it('imports server/app.ts and the WebSocket handlers only dynamically or for types', () => {
    const pinned = imports().filter((i) => REQUEST_PATH.includes(i.specifier) && !i.dynamic && !i.typeOnly)
    expect(pinned).toEqual([])
  })

  it('imports server/app.ts in exactly one place, the loadApp function', () => {
    const dynamicApp = imports().filter((i) => i.specifier === './app' && i.dynamic)
    expect(dynamicApp).toHaveLength(1)
    expect(source).toMatch(/function loadApp\(\): Promise<typeof import\('\.\/app'\)> \{\n\s*return import\('\.\/app'\);\n\s*\}/)
  })

  it('calls loadApp for every request', () => {
    expect(source).toMatch(/const listener: NodeRequestListener = async \(req, res\) => \{\n\s*const appModule = await loadApp\(\);/)
  })

  it('imports each WebSocket handler on its upgrade', () => {
    const dynamic = imports().filter((i) => i.dynamic).map((i) => i.specifier)
    expect(dynamic).toEqual(expect.arrayContaining(['../lib/terminal/ws', '../lib/realtime/ws']))
  })

  it('claims itself once per process before it creates anything', () => {
    const claim = source.indexOf("claimOncePerProcess('server/main.ts');")
    expect(claim).toBeGreaterThan(-1)
    expect(claim).toBeLessThan(source.indexOf('new WebSocketServer'))
  })
})

describe('server/main.ts takes its port from the reading the instance lock records', () => {
  // `Number('')` is 0: an empty PORT listened on a random port (#945).
  it('asks resolveListeningPort, and hands listen NaN rather than undefined when there is none', () => {
    expect(imports()).toContainEqual({ specifier: '../lib/net/listening-port', typeOnly: false, dynamic: false })
    expect(source).toContain('const port = resolveListeningPort(process.env.PORT) ?? Number.NaN;')
    expect(source).not.toMatch(/(Number|parseInt)\(process\.env\.PORT/)
  })
})
