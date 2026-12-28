/**
 * What the CLI may do with the databases by itself (refactor-5-1-cli.md §5.8).
 *
 * The npm CLI reads an instance's files with SQL of its own, so that an
 * instance that will not start can still be looked into. That SQL is a second
 * copy of what the server knows, so its amount only falls, and it changes
 * nothing: a write goes to the server, or is the statement a person typed into
 * `db sql`. A rule the CLI copies and holds equal by a comment is on a short
 * list that says what becomes of it.
 *
 * The counts are in `architecture/cli-sql.json` and equal the tree. The two
 * rules on SQL are fences. The third reads comments, which a fence blanks.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { readSourceFiles, REPO_ROOT, stripComments } from '../../helpers/source-tree'

const ROOTS = ['packages/quilltap/lib', 'packages/quilltap/bin']
const EXTENSIONS = ['.js', '.mjs', '.cjs']
/** A generated bundle is server source, held where it lives. */
const GENERATED = /\.generated\.js$/

const BASELINE = JSON.parse(readFileSync(path.join(REPO_ROOT, 'architecture', 'cli-sql.json'), 'utf8')) as {
  statements: Record<string, number>
  changingSql: Record<string, number>
}

function nodeHit(file: FenceFile, node: ts.Node): Hit {
  return hitAt(file, node.getStart(), node.end - node.getStart())
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, (child) => walk(child, visit))
}

// ─── Statements per module ───────────────────────────────────────────────────

const STATEMENT_CALLS = new Set(['prepare', 'exec', 'pragma'])

function isRegex(node: ts.Expression | undefined): boolean {
  if (node === undefined) return false
  if (ts.isParenthesizedExpression(node)) return isRegex(node.expression)
  return ts.isRegularExpressionLiteral(node) || (ts.isNewExpression(node) && node.expression.getText() === 'RegExp')
}

/** `db.prepare(…)`, `db.exec(…)` and `db.pragma(…)`. A regular expression has an `exec` too, and is not one. */
function statementCalls(file: FenceFile): Hit[] {
  const regexNames = new Set<string>()
  const calls: { call: ts.CallExpression; on: ts.Expression }[] = []
  walk(file.ast(), (node) => {
    if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) && isRegex(node.initializer)) {
      regexNames.add(node.name.getText())
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && STATEMENT_CALLS.has(node.expression.name.text)) {
      calls.push({ call: node, on: node.expression.expression })
    }
  })
  return calls
    .filter(({ call, on }) => {
      if ((call.expression as ts.PropertyAccessExpression).name.text !== 'exec') return true
      return !isRegex(on) && !(ts.isIdentifier(on) && regexNames.has(on.text))
    })
    .map(({ call }) => nodeHit(file, call))
}

defineFence({
  name: "the CLI's SQL statements",
  door: "the running server (lib/cli/server-client.js), or a module the core bundle shares (lib/cli-core/index.ts); the CLI's own SQL only shrinks (architecture/cli-sql.json)",
  roots: ROOTS,
  extensions: EXTENSIONS,
  exclude: [GENERATED],
  sees: [
    'packages/quilltap/bin/quilltap.js',
    'packages/quilltap/lib/docs-commands.js',
    'packages/quilltap/lib/maintenance-commands.js',
    'packages/quilltap/lib/cli/server-client.js',
  ],
  find: statementCalls,
  baseline: BASELINE.statements,
  catches: [
    "const rows = db.prepare('SELECT * FROM chats').all()",
    "const row = db?.prepare(sql).get(id)",
    "db.exec('VACUUM')",
    "open(file).pragma('quick_check')",
    'const WORD = /a/\ndb.exec(WORD_SQL)',
  ],
  passes: [
    'const m = /(\\d+)/.exec(text)',
    'const SPAN = /^(\\d+)$/\nconst m = SPAN.exec(text)',
    "const KINDS = [{ re: new RegExp('^a') }]\nfor (const { re } of KINDS) re.exec(name)",
    "const text = 'db.prepare(sql)'",
    'const prepared = prepare(sql)',
  ],
})

// ─── SQL that changes data ───────────────────────────────────────────────────

const NAME = String.raw`(?:"[^"]+"|\[[^\]]+\]|[^\s;]+)`
const CHANGES_DATA = [
  String.raw`\b(?:INSERT|REPLACE)\s+(?:OR\s+\w+\s+)?INTO\b`,
  String.raw`\bUPDATE\s+(?:OR\s+\w+\s+)?${NAME}\s+(?:AS\s+\w+\s+)?SET\b`,
  String.raw`\bDELETE\s+FROM\b`,
  String.raw`\b(?:DROP|ALTER)\s+(?:TABLE|INDEX|TRIGGER|VIEW)\b`,
  String.raw`\bCREATE\s+(?:(?:TEMP|TEMPORARY|VIRTUAL|UNIQUE)\s+)?(?:TABLE|INDEX|TRIGGER|VIEW)\b`,
].join('|')
/** In capitals, anywhere in a string. A sentence may say "nothing to delete from this store". */
const HOLDS_SQL = new RegExp(CHANGES_DATA, 'g')
/** In any letters, where a string starts. */
const STARTS_SQL = new RegExp(`^\\s*(?:${CHANGES_DATA})`, 'i')

/** What a string expression spells, with `?` for each part that is not literal. `null` when it is no string. */
function spelled(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `${spelled(span.expression) ?? '?'}${span.literal.text}`).join('')
  if (ts.isParenthesizedExpression(node)) return spelled(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [spelled(node.left), spelled(node.right)]
    return left === null && right === null ? null : `${left ?? '?'}${right ?? '?'}`
  }
  return null
}

/** The parts of a string expression that are not strings themselves. */
function openParts(node: ts.Node): ts.Node[] {
  if (spelled(node) === null) return [node]
  if (ts.isTemplateExpression(node)) return node.templateSpans.flatMap((span) => openParts(span.expression))
  if (ts.isParenthesizedExpression(node)) return openParts(node.expression)
  return ts.isBinaryExpression(node) ? [...openParts(node.left), ...openParts(node.right)] : []
}

/** One hit for each statement in a string. A joined string is read once, as the whole. */
function changingSql(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const visit = (node: ts.Node): void => {
    const text = spelled(node)
    const found = text === null ? 0 : [...text.matchAll(HOLDS_SQL)].length || (STARTS_SQL.test(text) ? 1 : 0)
    for (let i = 0; i < found; i++) hits.push(nodeHit(file, node))
    if (found > 0) openParts(node).forEach(visit)
    else ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

defineFence({
  name: "the CLI's SQL that changes data",
  door: 'the running server (lib/cli/server-client.js): the CLI writes no row by itself, except by the statement a person types into `db sql` or `db repl`',
  roots: ROOTS,
  extensions: EXTENSIONS,
  // The catalogue holds the help, and its examples of `db sql`.
  exclude: [GENERATED, 'packages/quilltap/lib/cli/catalogue'],
  sees: ['packages/quilltap/lib/docs-commands.js', 'packages/quilltap/lib/db-raw.js', 'packages/quilltap/lib/maintenance-commands.js'],
  find: changingSql,
  baseline: BASELINE.changingSql,
  catches: [
    "db.prepare('INSERT INTO tags (id) VALUES (?)')",
    'db.prepare(`insert or ignore into "tags" ("id") values (?)`)',
    "db.prepare('REPLACE INTO tags (id) VALUES (?)')",
    'db.prepare(`UPDATE ${table} SET name = ? WHERE id = ?`)',
    'db.prepare(`UPDATE "chat messages"\n  SET content = ?`)',
    'db.prepare(`DELETE FROM ${table} WHERE id = ?`)',
    "db.prepare('DELETE ' + 'FROM tags WHERE id = ?')",
    "db.prepare(`WITH gone AS (SELECT id FROM tags) DELETE FROM tags WHERE id IN gone`)",
    "db.exec('DROP TABLE IF EXISTS tags')",
    "db.exec('ALTER TABLE tags ADD COLUMN colour TEXT')",
    "const SQL = 'CREATE TABLE IF NOT EXISTS tags (id TEXT)'",
    'db.exec(`${open("CREATE TEMP TABLE t (id)")} x`)',
    "run(list + 'delete from tags')",
  ],
  passes: [
    "db.prepare('SELECT updatedAt FROM tags WHERE deleted = 0').all()",
    "warn('Update the CLI, or set QUILLTAP_URL.')",
    "say('Nothing to delete from this store.')",
    'const NOT_PREVIEWED = /^(DROP TABLE|DELETE FROM)\\b/i',
  ],
})

// ─── Copies held by a comment ────────────────────────────────────────────────

/**
 * Rules the CLI copies and holds equal to the server's by a comment, each as
 * `file -> what the comment names`, with what becomes of it (§5.7 and §5.10 of
 * the spec). A new copy is never added: import the rule through the core
 * bundle, or hold the two answers equal with a test.
 */
const HELD_BY_COMMENT: Readonly<Record<string, string>> = {
  'packages/quilltap/lib/db-commands.js -> lib/characters/archive-bundles.ts': 'the names of a bundle and its sidecar; S16.P7 imports them',
  'packages/quilltap/lib/db-commands.js -> lib/database/repositories/vault-overlay/': 'the lists of vault files; S16.P7 imports them',
  'packages/quilltap/lib/dbkey-restore.js -> lib/startup/db-encryption-state.ts': 'the state of a database file; S16.P8 imports it',
  'packages/quilltap/lib/file-verify-commands.js -> lib/startup/materialize-cloud-files.ts': 'the test for an evicted file; S16.P7 imports it',
  'packages/quilltap/lib/maintenance-commands.js -> lib/embedding/prune-embedding-status.ts': 'the owners of status rows; S16.P13 deletes it',
  'packages/quilltap/lib/maintenance-commands.js -> lib/mount-index/orphan-store-reaper.ts': 'the sweep of orphaned files; S16.P13 deletes it',
}

const SAYS_IT_COPIES = /\bmirrors?\b|\bkeep the two\b|\bin (?:step|sync)\b(?! with each other\b)/i
const SERVER_PATH = /(?<![\w./-])lib\/[\w.-]+(?:\/[\w.-]+)*\/?/g

/** The comments of a file, a run of `//` lines as one, each on one line without its leading stars. */
function commentsOf(text: string): string[] {
  const code = stripComments(text)
  const comments: string[] = []
  let start = -1
  let end = -1
  const close = (): void => {
    if (start !== -1) comments.push(text.slice(start, end).replace(/\n[ \t]*(?:\*(?!\/)|\/{2})?/g, ' ').replace(/\s+/g, ' '))
    start = -1
  }
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== code[i]) {
      if (start !== -1 && /\n[ \t]*\n/.test(text.slice(end, i))) close()
      if (start === -1) start = i
      end = i + 1
    } else if (code[i].trim() !== '') close()
  }
  close()
  return comments
}

/** The server's files a comment says its code copies. A path of the CLI's own `lib/` is not one. */
function copiesHeldByComment(text: string): string[] {
  return commentsOf(text)
    .filter((comment) => SAYS_IT_COPIES.test(comment))
    .flatMap((comment) => comment.match(SERVER_PATH) ?? [])
    .map((named) => named.replace(/\.+$/, ''))
    .filter((named) => !named.endsWith('.js') && !existsSync(path.join(REPO_ROOT, 'packages', 'quilltap', named)))
}

describe('a rule the CLI copies is not held by a comment', () => {
  const files = readSourceFiles({ roots: ROOTS, extensions: EXTENSIONS, exclude: [GENERATED] })
  const found = new Set(files.flatMap(({ rel, text }) => copiesHeldByComment(text).map((named) => `${rel} -> ${named}`)))

  it('reads the hand-written files of the CLI', () => {
    expect(files.map(({ rel }) => rel)).toEqual(expect.arrayContaining(['packages/quilltap/bin/quilltap.js', 'packages/quilltap/lib/db-commands.js']))
  })

  it('no new copy: import the rule through the core bundle, or compare the two answers in a test', () => {
    expect([...found].filter((copy) => !(copy in HELD_BY_COMMENT))).toEqual([])
  })

  it('every copy on the list is still there', () => {
    expect(Object.keys(HELD_BY_COMMENT).filter((copy) => !found.has(copy))).toEqual([])
  })

  it.each([
    ['a mirror', '/** Mirror of lib/startup/db-encryption-state.ts. */', 'lib/startup/db-encryption-state.ts'],
    ['a mirror, in capitals and quoted', '// MIRRORS the `gc` of\n// `lib/mount-index/orphan-store-reaper.ts`.', 'lib/mount-index/orphan-store-reaper.ts'],
    ['a phrase over two lines', '/*\n * See lib/characters/archive-bundles.ts, and stay in\n * step with it.\n */', 'lib/characters/archive-bundles.ts'],
    ['keep the two equal', 'x() // keep the two equal (lib/logger.ts)', 'lib/logger.ts'],
    ['a folder that has gone', '// Must stay in sync with DESCRIPTORS in\n// lib/no-such-folder/. It is the only home.', 'lib/no-such-folder/'],
    ['a comment after a glob in a string', "const g = 'Tools/*.json'\n// mirrors lib/logger.ts\n/* the end */", 'lib/logger.ts'],
  ])('catches %s', (_what, source, named) => {
    expect(copiesHeldByComment(`${source}\nconst x = 1\n`)).toEqual([named])
  })

  it.each([
    ["a file of the CLI's own", '// Mirrors what the sink does (lib/cli/output.js).'],
    ["a folder of the CLI's own", '// Kept in step with lib/cli/catalogue/.'],
    ['two things the feature keeps equal', '// Keeps a store and a folder in step with each other (`lib/mount-index/sync/`).'],
    ['the server\'s own code', '// The levels come from lib/logger.ts, through the core bundle.'],
    ['a string', "say('mirrors lib/logger.ts')"],
    ['another comment', '// Mirrors the order below.\nconst a = 1\n// See lib/logger.ts.'],
    ['a comment after a blank line', '// Mirrors the order below.\n\n// See lib/logger.ts.'],
  ])('passes %s', (_what, source) => {
    expect(copiesHeldByComment(`${source}\nconst x = 1\n`)).toEqual([])
  })
})
