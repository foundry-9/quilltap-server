/**
 * Who may make the mount index file (refactor 5.1, S15.P22, #1690). The driver
 * makes a file that is not there, so an opener that does not say otherwise
 * turns a missing mount index into an empty one, and every character is gone
 * from the lists.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

const DRIVER = /^better-sqlite3(?:-multiple-ciphers)?$/

/** An expression without what does not change its value: brackets, an `await`, a type assertion. */
function bare(node: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
    node = node.expression
  }
  return node
}

/** `require('better-sqlite3')`, by any path that ends in it, and `import('better-sqlite3')`. */
function loadsDriver(node: ts.Expression): boolean {
  if (!ts.isCallExpression(node)) return false
  const callee = node.expression
  if (callee.kind !== ts.SyntaxKind.ImportKeyword && !(ts.isIdentifier(callee) && /require$/i.test(callee.text))) return false
  let found = false
  const look = (inner: ts.Node): void => {
    if (ts.isStringLiteralLike(inner) && DRIVER.test(inner.text.split('/').at(-1) ?? '')) found = true
    ts.forEachChild(inner, look)
  }
  node.arguments.forEach(look)
  return found
}

/**
 * Every call of the driver, with or without `new`, that could make a file. The
 * driver is known by what a name is bound to in the file, whatever the name;
 * `Database` always counts. Left alone: a database in memory, and options that
 * are an object literal with `fileMustExist: true` or `readonly: true` in it,
 * which nothing spread after can undo.
 */
function opensThatMayMakeAFile(file: FenceFile): Hit[] {
  const names = new Set(['Database'])
  const isDriver = (given: ts.Expression): boolean => {
    const node = bare(given)
    if (ts.isIdentifier(node)) return names.has(node.text)
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'default') return isDriver(node.expression)
    if (ts.isBinaryExpression(node)) return isDriver(node.left) || isDriver(node.right)
    if (ts.isConditionalExpression(node)) return isDriver(node.whenTrue) || isDriver(node.whenFalse)
    return loadsDriver(node)
  }
  const bind = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && DRIVER.test((node.moduleSpecifier as ts.StringLiteral).text) && !node.importClause?.isTypeOnly) {
      const { name, namedBindings } = node.importClause ?? {}
      if (name) names.add(name.text)
      if (namedBindings && ts.isNamespaceImport(namedBindings)) names.add(namedBindings.name.text)
      if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const named of namedBindings.elements) {
          if (!named.isTypeOnly && (named.propertyName ?? named.name).text === 'default') names.add(named.name.text)
        }
      }
    }
    if (ts.isVariableDeclaration(node) && node.initializer && isDriver(node.initializer)) {
      if (ts.isIdentifier(node.name)) names.add(node.name.text)
      if (ts.isObjectBindingPattern(node.name)) {
        for (const element of node.name.elements) {
          if (element.propertyName?.getText() === 'default' && ts.isIdentifier(element.name)) names.add(element.name.text)
        }
      }
    }
    if (
      ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left) && isDriver(node.right)
    ) names.add(node.left.text)
    ts.forEachChild(node, bind)
  }
  // Again until nothing is added: a name may stand for one that is bound further down.
  for (let before = 0; before !== names.size;) {
    before = names.size
    bind(file.ast())
  }

  const safe = (args: readonly ts.Expression[]): boolean => {
    if (args[0] && ts.isStringLiteralLike(args[0]) && args[0].text === ':memory:') return true
    const options = args[1] && bare(args[1])
    if (!options || !ts.isObjectLiteralExpression(options)) return false
    return options.properties.some((property, at) =>
      ts.isPropertyAssignment(property) && /^(?:fileMustExist|readonly)$/.test(property.name.getText()) &&
      property.initializer.kind === ts.SyntaxKind.TrueKeyword &&
      !options.properties.slice(at + 1).some(ts.isSpreadAssignment))
  }
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && isDriver(node.expression) && !safe(node.arguments ?? [])) {
      hits.push(hitAt(file, node.getStart(), node.end - node.getStart()))
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

defineFence({
  name: 'a database opened so that a missing file is made',
  door: '`openOrCreateMountIndexFile` (`lib/database/backends/sqlite/mount-index-file.ts`) for the mount index; for any other opener `new Database(path, { fileMustExist: true })`, or `readonly: true`',
  roots: ['lib', 'server', 'migrations', 'scripts', 'packages/quilltap/lib', 'packages/quilltap/bin'],
  extensions: ['.ts', '.js', '.mjs', '.cjs', '.mts'],
  exclude: [/\.generated\.js$/],
  sees: [
    'lib/database/backends/sqlite/mount-index-file.ts',
    'migrations/scripts/provision-general-mount.ts',
    'migrations/lib/database-utils.ts',
    'packages/quilltap/lib/db-helpers.js',
  ],
  find: opensThatMayMakeAFile,
  allowed: {
    'lib/database/backends/sqlite/mount-index-file.ts': { matches: 1, reason: 'the door: it asks the main database first' },
    'lib/database/backends/sqlite/client.ts': { matches: 1, reason: 'the main database, which a new instance does not have yet' },
    'lib/database/backends/sqlite/sibling-client.ts': { matches: 1, reason: 'the LLM logs; the mount index passes its own opener' },
    'lib/startup/db-encryption-converter.ts': { matches: 2, reason: 'the working copy that the conversion has just written' },
    'migrations/lib/database-utils.ts': { matches: 1, reason: 'openEncryptedSqlite: the main database and, for the bootstrap, the LLM logs' },
    'migrations/scripts/move-llm-logs-to-separate-db.ts': { matches: 1, reason: 'the migration that makes the LLM logs database' },
    'migrations/scripts/add-llm-logs-autonomous-run-id-column.ts': { matches: 1, reason: 'the LLM logs' },
    'migrations/scripts/add-llm-logs-raw-provider-usage-column.ts': { matches: 1, reason: 'the LLM logs' },
    'migrations/scripts/add-llm-logs-request-hashes-column.ts': { matches: 1, reason: 'the LLM logs' },
    'migrations/scripts/add-llm-logs-storyteller-round-id-column.ts': { matches: 1, reason: 'the LLM logs' },
  },
  catches: [
    `const db = new Database(getMountIndexDatabasePath())`,
    `const db = new Database(dbPath, { timeout: 5000 })`,
    `const db = new Database(dbPath, { readonly })`,
    `const db = new Database(\n  dbPath,\n)`,
    `import Driver from 'better-sqlite3'\nnew Driver(dbPath)`,
    `import { default as Driver } from 'better-sqlite3'\nnew Driver(dbPath)`,
    `import * as driver from 'better-sqlite3'\nnew driver.default(dbPath)`,
    `const Driver = require('better-sqlite3')\nnew Driver(dbPath)`,
    `const Driver = require(path.join(ROOT, 'node_modules', 'better-sqlite3'))\nnew Driver(dbPath)`,
    `let Driver\ntry { Driver = require('better-sqlite3-multiple-ciphers') } catch { Driver = null }\nnew Driver(dbPath)`,
    `const { default: Driver } = await import('better-sqlite3')\nnew Driver(dbPath)`,
    `const Driver = (await import('better-sqlite3')).default\nnew Driver(dbPath)`,
    `import Database from 'better-sqlite3'\nconst Renamed = Database\nnew Renamed(dbPath)`,
    `const db = new (require('better-sqlite3'))(dbPath)`,
    `const db = Database(dbPath)`,
    `const db = new Database(dbPath, readonly ? { readonly: true } : {})`,
    `const db = new Database(dbPath, { nested: { readonly: true } })`,
    `const db = new Database(dbPath, { fileMustExist: true, ...options })`,
    `const db = new Database(dbPath, options)`,
  ],
  passes: [
    `const db = new Database(dbPath, { fileMustExist: true })`,
    `const db = new Database(source.path(), { readonly, fileMustExist: true, timeout: 5000 })`,
    `const db = new Database(dbPath, { readonly: true })`,
    `const memory = new Database(':memory:')`,
    `const db = new Database(dbPath, { ...options, fileMustExist: true })`,
    `const Driver = require('better-sqlite3')\nnew Driver(dbPath, { readonly: true })`,
    `// new Database(dbPath)`,
    `new Driver(dbPath)`,
    `import type { Database as DatabaseType } from 'better-sqlite3'`,
  ],
})

defineFence({
  name: 'the migrations\' opener that makes a missing file, used for a sibling database',
  door: '`openMountIndexDbIfPresent` or `openOrCreateMountIndexDb` (`migrations/lib/database-utils.ts`)',
  roots: ['lib', 'server', 'migrations', 'scripts'],
  sees: ['migrations/lib/database-utils.ts', 'migrations/bootstrap/index.ts'],
  find: /(?<!function )\bopenEncryptedSqlite\s*\(/,
  allowed: {
    'migrations/lib/database-utils.ts': { matches: 2, reason: 'the main database, and the LLM logs where the file is there' },
    'migrations/bootstrap/index.ts': { matches: 1, reason: 'the LLM logs of a new instance' },
  },
  catches: [`const db = openEncryptedSqlite(getMountIndexDatabasePath())`],
  passes: [`export function openEncryptedSqlite(dbPath: string) {}`, `const db = openOrCreateMountIndexDb()`],
})
