/**
 * The ratchet on hidden failures (refactor 5.1, S1 §5.10; "Repositories" in
 * docs/developer/rules/data-and-jobs.md). A repository read that fails throws,
 * and a caller that prefers an empty answer says so with `readOr`. What is left
 * of the old way is counted per file in `architecture/repository-failures.json`.
 * A count above it fails, and so does one below it: lower the number in the
 * change that earns it. S1.P28 makes this a ban.
 */

import ts from 'typescript'

import BASELINE from '../../../architecture/repository-failures.json'
import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { kindOfMethod, nodesWhere, repositoryMethodCalled } from '../../helpers/repository-calls'

const REPOSITORIES = 'lib/database/repositories'
const SETTINGS = 'lib/instance-settings'
const ROOTS = ['lib', 'server', 'migrations'] as const
const BASE = `${REPOSITORIES}/base.repository.ts`

const hit = (file: FenceFile, node: ts.Node): Hit => hitAt(file, node.getStart(), node.getWidth())

/** The nodes of a file a rule is about, skipping the parse when `word` is not in it. */
const nodesOf = (file: FenceFile, word: RegExp, test: (node: ts.Node) => boolean): ts.Node[] =>
  word.test(file.code) ? nodesWhere(file.ast(), test) : []

const calledName = (node: ts.CallExpression): string | undefined =>
  ts.isIdentifier(node.expression) ? node.expression.text
    : ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text
      : undefined

// ─── Fallbacks ───────────────────────────────────────────────────────────────

/** Whether a call answers something of its own choosing when it fails. */
function hasFallback(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false
  const name = calledName(node)
  if (name === 'safeQuery' || name === 'readQuery') return node.arguments.length >= 4
  if (name !== 'withRawDb') return false
  const mode = node.arguments[4]
  return !(mode && ts.isStringLiteralLike(mode) && mode.text !== 'fallback')
}

const FALLBACK_KINDS = {
  read: 'a read that throws (`safeQuery` without a fallback); a caller that may do without it uses `readOr`',
  write: '`safeWrite`, which has no fallback',
  unknown: 'a method name that says whether it reads or writes, and then no fallback',
} as const

for (const kind of ['read', 'write', 'unknown'] as const) {
  const method = { read: 'findByOwner', write: 'deleteByOwner', unknown: 'aggregate' }[kind]
  const other = kind === 'read' ? 'deleteByOwner' : 'findByOwner'
  defineFence({
    name: `fallbacks in repository methods: ${kind}`,
    door: FALLBACK_KINDS[kind],
    roots: ROOTS,
    sees: [BASE],
    find: (file) => nodesOf(file, /safeQuery|readQuery|withRawDb/, hasFallback)
      // The base's own two wrappers hand on what they were given.
      .filter((node) => !(file.rel === BASE && /^(safeQuery|readQuery)$/.test(enclosingFunction(file, node.getStart()) ?? '')))
      .filter((node) => kindOfMethod(enclosingFunction(file, node.getStart()) ?? '') === kind)
      .map((node) => hit(file, node)),
    baseline: BASELINE.fallbacks[kind],
    catches: [
      `class R { async ${method}() { return this.safeQuery(async () => go(), 'Error', {}, []) } }`,
      `class R { async ${method}() { return this.withRawDb([], (db) => go(db), 'Error') } }`,
      `class R { async ${method}() { return this.withRawDb([], (db) => go(db), 'Error', {}, strict ? 'rethrow' : 'fallback') } }`,
    ],
    passes: [
      `class R { async ${method}() { return this.safeQuery(async () => go(), 'Error', {}) } }`,
      `class R { async ${method}() { return this.safeWrite(async () => go(), 'Error', {}) } }`,
      `class R { async ${method}() { return this.withRawDb([], (db) => go(db), 'Error', {}, 'rethrow') } }`,
      `class R { async ${other}() { return this.safeQuery(async () => go(), 'Error', {}, []) } }`,
    ],
  })
}

// ─── Catches ─────────────────────────────────────────────────────────────────

defineFence({
  name: 'silent catches in the repositories and the instance settings',
  door: '`safeQuery` for a read and `safeWrite` for a write, or a catch that throws',
  roots: [REPOSITORIES, SETTINGS],
  sees: [BASE, `${SETTINGS}/index.ts`],
  find: (file) => nodesOf(file, /\bcatch\b/, (node) => ts.isCatchClause(node) && nodesWhere(node.block, ts.isThrowStatement).length === 0)
    .map((node) => hit(file, node)),
  baseline: BASELINE.silentCatches,
  catches: ['async function f() { try { return await go() } catch (error) { logger.warn("no"); return [] } }'],
  passes: ['async function f() { try { return await go() } catch (error) { if (!expected(error)) throw error; return [] } }'],
})

// ─── The row an update starts from ───────────────────────────────────────────

/** The finders that answer null for a row they could not read, or one that is damaged. */
const SOFT_ROW_READS = new Set(['findById', '_findById', 'findByIdRaw', 'findOneByFilter'])
const ROW_UPDATES = new Set(['update', '_update', 'updateOne'])

defineFence({
  name: 'an update that starts from a finder',
  door: '`readForUpdate` (the stored row, unvalidated) or `readValidForUpdate` (when the patch is worked out from the row), in base.repository.ts. A finder answers null for a row it could not read, and the edit is then lost as "no such row"',
  roots: [REPOSITORIES],
  sees: [BASE],
  find: (file) => nodesOf(file, /\bfind(?:ById|ByIdRaw|OneByFilter)\b/, ts.isMethodDeclaration)
    .filter((method) => nodesWhere(method, (node) => ts.isCallExpression(node) && ROW_UPDATES.has(calledName(node) ?? '')).length > 0)
    .flatMap((method) => nodesWhere(method, (node) => ts.isCallExpression(node) && SOFT_ROW_READS.has(calledName(node) ?? '')))
    .map((node) => ({ ...hit(file, node), within: enclosingFunction(file, node.getStart()) })),
  allowed: {
    'lib/database/repositories/conversation-chunks.repository.ts#upsert': 'found by its chat and place and not by id; S1.P25 makes the finder throw',
  },
  catches: [
    'class R { async update(id, data) { const row = await this.findById(id); return row ? this._update(id, data) : null } }',
    'class Ops { async add(id) { const chat = await this.ctx.findById(id); if (!chat) return null; return this.ctx.update(id, {}) } }',
  ],
  passes: [
    'class R { async update(id, data) { const row = await this.readForUpdate(id); return row ? this._update(id, data, row) : null } }',
    'class R { async findById(id) { return this._findById(id) } }',
  ],
})

// ─── The kind of an error ────────────────────────────────────────────────────

defineFence({
  name: 'a schema error told by its class or its name',
  door: '`isRefusedBySchema` or `isSchemaError` (lib/database/repository-errors.ts). After a repository call a `ZodError` is only half of it: a stored row that does not fit is an `InvalidRowError`',
  roots: [...ROOTS, 'packages', 'plugins'],
  exclude: ['lib/database/repository-errors.ts'],
  sees: ['lib/import/quilltap-import/import-chat-sidecars.ts', 'lib/llm/fallback/engine.ts', 'lib/public-error-text.ts'],
  find: /\binstanceof\s+(?:\w+\.)*\$?ZodError\b|['"`]\$?ZodError['"`]/,
  // Each answers for input it received itself. A damaged stored row is no
  // mistake in the request, and falls to its 500 or to the middleware.
  allowed: {
    'lib/database/repositories/stored-row.ts': { matches: 3, reason: 'makes the InvalidRowError out of it, or says that the patch is at fault' },
    'lib/env.ts': { matches: 1, reason: 'the process environment, parsed in the same try' },
    'lib/api/middleware/map-error.ts': { matches: 1, reason: 'the 400 for a request body; the damaged row has an arm below it' },
    'lib/api/responses.ts': { matches: 1, reason: 'the 400 for the input of a wrapped handler' },
    'lib/api/instance-setting-handlers.ts': { matches: 1, reason: 'the patch in the request body' },
    'lib/mount-index/scenario-item-route-factory.ts': { matches: 1, reason: 'the scenario in the request body' },
    'lib/profiles/routes/profile-route-factory.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/services/chat-message/turn-stream.ts': { matches: 1, reason: 'a payload refused during a turn; the damaged row has an arm below it' },
    'lib/system-tools/ai-import.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/system-tools/almanack-reports.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/system-tools/delete-data.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/system-tools/export.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/system-tools/import.ts': { matches: 2, reason: 'the request bodies of preview and import, for the middleware to answer' },
    'lib/system-tools/tasks-queue.ts': { matches: 1, reason: 'the request body, for the middleware to answer' },
    'lib/wardrobe/routes/preview-avatar.ts': { matches: 1, reason: 'the request body, parsed alone in its try' },
    'lib/wardrobe/routes/transfer.ts': { matches: 1, reason: 'the transfer in the request body' },
    'server/routes/v1/api-keys/[id]/route.ts': { matches: 2, reason: 'the request bodies, for the middleware to answer' },
    'server/routes/v1/chats/[id]/actions/outfit.ts': { matches: 2, reason: 'the request bodies of equip and rollback' },
    'server/routes/v1/chats/[id]/actions/regenerate-avatar.ts': { matches: 1, reason: 'the request body of a regeneration' },
    'server/routes/v1/chats/[id]/actions/storyteller.ts': { matches: 1, reason: 'the request bodies of a round' },
    'server/routes/v1/chats/[id]/autonomous-room/route.ts': { matches: 1, reason: 'the settings in the request body, parsed alone in their try' },
    'server/routes/v1/terminals/route.ts': { matches: 1, reason: 'the request body of a new session' },
    'server/routes/v1/terminals/[id]/route.ts': { matches: 2, reason: 'the request bodies of signal and write' },
    'server/routes/v1/wardrobe/[itemId]/images/route.ts': { matches: 1, reason: 'the picture named in the request body' },
  },
  catches: [
    'const isRowAtFault = (error: unknown) => error instanceof ZodError || isConstraintError(error)',
    'if (error instanceof z.ZodError) return null',
    "if (name === 'ZodError') return null",
  ],
  passes: [
    'const isRowAtFault = (error: unknown) => isRefusedBySchema(error) || isConstraintError(error)',
    'function inputError(error: z.ZodError): string { return error.message }',
  ],
})

// ─── The log ─────────────────────────────────────────────────────────────────

/** Every class of the family (`UnreadableError`) that has a constructor call somewhere. The fence after this one keeps the list whole. */
const UNREADABLE_CLASSES = [
  'RepositoryReadError', 'InvalidRowError', 'UnreadableColumnError', 'InvalidSettingError', 'CharacterVaultUnavailableError', 'ProjectStoreUnavailableError', 'GroupStoreUnavailableError',
  'ImageGuidanceUnreadableError', 'ReachUnreadableError', 'HistoryDocumentUnreadableError',
]

const makesUnreadable = (node: ts.Node): boolean =>
  (ts.isNewExpression(node) && UNREADABLE_CLASSES.includes(node.expression.getText().split('.').pop()!))
  || (ts.isCallExpression(node) && calledName(node) === 'createUnavailableError')

/** Whether a node is the error handed to `loggedUnreadable(error, …)`. */
const isLogged = (node: ts.Node): boolean =>
  ts.isCallExpression(node.parent) && calledName(node.parent) === 'loggedUnreadable' && node.parent.arguments[0] === node

defineFence({
  name: 'an unreadable thing that is not logged where it is found',
  door: '`throw loggedUnreadable(new …Error(…), message, context)` (lib/database/log-unreadable.ts). The guards it passes on the way out do not log it again, and one with a fallback hides it',
  roots: ROOTS,
  sees: ['lib/characters/vault/hydrate.ts', 'lib/characters/vault/layout.ts', 'lib/characters/vault/readers.ts', 'lib/database/document-store-overlay.ts', 'lib/database/repositories/stored-row.ts'],
  find: (file) => nodesOf(file, new RegExp(`${UNREADABLE_CLASSES.join('|')}|createUnavailableError`), (node) => makesUnreadable(node) && !isLogged(node))
    .map((node) => hit(file, node)),
  allowed: {
    'lib/database/repositories/safe-query.ts': { matches: 1, reason: 'logged by `logFailure` just above, which also covers a failure that becomes a fallback' },
    'lib/database/table.ts': { matches: 1, reason: 'handed to the caller that asked for it (`onUnreadable`, `getStored`), which names the row; one that is thrown is logged' },
    'lib/projects/project-store/overlay.ts': { matches: 1, reason: 'made for the overlay engine, which logs it' },
    'lib/groups/group-store/overlay.ts': { matches: 1, reason: 'made for the overlay engine, which logs it' },
  },
  catches: [
    "throw new CharacterVaultUnavailableError(row.id, mountPointId, 'properties.json missing')",
    "throw config.createUnavailableError(row.id, mountId, 'properties.json missing')",
    "const invalid = new InvalidRowError('jars', id, issues); throw invalid",
  ],
  passes: [
    "throw loggedUnreadable(new InvalidRowError('jars', id, issues), 'A stored row is damaged', { id })",
    'if (error instanceof CharacterVaultUnavailableError) return null',
  ],
})

defineFence({
  name: 'a class of unreadable error the fence above does not know',
  door: 'its name in UNREADABLE_CLASSES, in this file, so that every place that makes one has to log it',
  roots: ROOTS,
  sees: ['lib/database/repository-errors.ts', 'lib/characters/vault/layout.ts'],
  find: (file) => nodesOf(file, /\bextends\b/, (node) =>
    ts.isClassLike(node)
    && node.heritageClauses?.some((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword
      && clause.types.some((type) => ['UnreadableError', ...UNREADABLE_CLASSES].includes(type.expression.getText()))) === true
    && !UNREADABLE_CLASSES.includes(node.name?.text ?? '')).map((node) => hit(file, node)),
  catches: ["class LedgerUnreadableError extends UnreadableError { readonly code = 'LEDGER' }"],
  passes: ["class InvalidRowError extends UnreadableError { readonly code = 'INVALID_ROW' }", 'class Refused extends Error {}'],
})

// ─── Second names ────────────────────────────────────────────────────────────

const SECOND_NAME = /^\w+OrThrow$/

const declaresSecondName = (node: ts.Node): boolean =>
  (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name !== undefined && SECOND_NAME.test(node.name.getText())

/** The names of the repositories' strict reads, the settings' and `classifyMountOrThrow`; not every `…OrThrow` in the tree is a read of ours. */
const CALLED_SECOND_NAME = /^_?(?:(?:find|count|classify)\w*|get(?:ApiKeys|\w*Settings|\w*MountPointId)|read\w*Setting)OrThrow$/

defineFence({
  name: 'a second, strict name for a repository read',
  door: 'the plain name, with `readFailure` set to throw once its callers are read',
  roots: [REPOSITORIES],
  sees: [BASE],
  find: (file) => nodesOf(file, /OrThrow\b/, declaresSecondName).map((node) => hit(file, node)),
  baseline: BASELINE.orThrowNames,
  catches: ['class R { async findByNameOrThrow(name: string) { return this.go(name) } }'],
  passes: ['class R { async findByName(name: string) { return this.go(name) } }'],
})

defineFence({
  name: 'calls of a strict second name',
  door: 'the plain name, once it throws',
  roots: ROOTS,
  sees: [BASE],
  find: (file) => nodesOf(file, /OrThrow\b/, (node) => ts.isCallExpression(node) && CALLED_SECOND_NAME.test(calledName(node) ?? ''))
    .map((node) => hit(file, node)),
  baseline: BASELINE.orThrowCalls,
  catches: ['const rows = await repos.chats.findAllOrThrow()'],
  passes: ['const rows = await repos.chats.findAll()', 'const body = await readJsonOrThrow(response)'],
})

defineFence({
  name: 'the strict scope',
  door: 'a finder that throws by itself; `readOr` for one that may fail',
  roots: ROOTS,
  exclude: [`${REPOSITORIES}/strict-failures.ts`],
  sees: ['lib/import/quilltap-import-service.ts'],
  find: /\bwith(?:StrictRepositoryFailures|RepositoryFallbacks)\s*(?:<[^>]*>)?\s*\(/,
  baseline: BASELINE.strictScope,
  catches: [
    'const row = await withStrictRepositoryFailures(() => repos.chats.findById(id))',
    'await withRepositoryFallbacks(async () => queue())',
  ],
  passes: ["import { withStrictRepositoryFailures } from './strict-failures'"],
})

// ─── Outside the layer ───────────────────────────────────────────────────────

/** Whether an expression says the same whatever failed: a literal, an empty collection, or nothing. */
function isLiteral(node: ts.Node): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return isLiteral(node.expression)
  if (ts.isLiteralExpression(node) || ts.isPrefixUnaryExpression(node) || ts.isVoidExpression(node)) return true
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isLiteral)
  if (ts.isObjectLiteralExpression(node)) return node.properties.every((p) => ts.isPropertyAssignment(p) && isLiteral(p.initializer))
  if (ts.isNewExpression(node)) return (node.arguments?.length ?? 0) === 0
  if (ts.isBlock(node)) return node.statements.length === 0
  return ['null', 'undefined', 'true', 'false'].includes(node.getText())
}

/** `repos.x.find(…).catch(() => null)`. */
function catchesIntoALiteral(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || calledName(node) !== 'catch' || !ts.isPropertyAccessExpression(node.expression)) return false
  const [handler] = node.arguments
  return handler !== undefined && ts.isArrowFunction(handler) && isLiteral(handler.body) && repositoryMethodCalled(node.expression.expression) !== null
}

defineFence({
  name: 'a repository call that catches into a literal',
  door: '`readOr(fallback, read, why)`, or a plain read',
  roots: ROOTS,
  exclude: [REPOSITORIES],
  sees: ['lib/cascade-delete.ts'],
  find: (file) => nodesOf(file, /\.catch\s*\(/, catchesIntoALiteral).map((node) => hit(file, node)),
  baseline: BASELINE.literalCatches,
  catches: [
    'const chat = await repos.chats.findById(id).catch(() => null)',
    'const chats = await getRepositories().chats.findAll().catch(() => [] as Chat[])',
    'const names = await ctx.repos.characters\n  .findNamesByIds(ids)\n  .catch(() => new Map<string, string>())',
  ],
  passes: [
    'const chat = await repos.chats.findById(id)',
    'const body = await response.json().catch(() => null)',
    'await repos.chats.update(id, patch).catch((error) => { logger.error("no", { error }) })',
  ],
})

it('a directory that has been swept has none left', () => {
  const left = Object.keys(BASELINE.literalCatches).filter((file) =>
    BASELINE.swept.some((directory) => file === directory || file.startsWith(`${directory}/`)))
  expect(left).toEqual([])
})
