/**
 * An update that finds no row to change answers null, and whoever asked for it
 * looks at that null and never takes it for done (refactor 5.1, S1.P11;
 * "Repositories" in docs/developer/rules/data-and-jobs.md).
 *
 * The door is `stillThere` (lib/database/repository-errors.ts), which throws
 * for null, or a test of the answer where the caller has something of its own
 * to say. The gate fails on an answer that is dropped, on one replaced by a
 * fallback (`updated ?? row`), and on one kept in a variable that nothing
 * tests. A write that is the value of a callback counts as the call the
 * callback is given to (`withLock(id, () => repos.x.update(…))`).
 *
 * Not followed: a write that a named function returns or that stands in an
 * object (`{ update: (row) => repos.x.update(…) }`). Whoever is given it has to
 * look; `insertUnderPolicy` and the import's `reconcileRow` do.
 *
 * The methods are read from the repository classes themselves: a write whose
 * declared answer may be null. The census of 2026-12-28 found 189 such calls
 * outside the repositories and the job handlers.
 */

import ts from 'typescript'

import { createRepositories } from '@/lib/database/repositories'
import { classifyRepositoryMethod } from '@/lib/repositories/method-classification'
import { defineFence, enclosingFunction, hitAt, type Allowance, type FenceFile, type Hit } from '../../helpers/fence'
import { mayAnswerNull, nodesWhere } from '../../helpers/repository-calls'

const REPOSITORIES = 'lib/database/repositories'

// ─── What the gate leaves to others ──────────────────────────────────────────

/** Tables whose rows nobody edits by hand, and why a null of theirs is not a lost edit. */
const OTHER_TABLES: Readonly<Record<string, string>> = {
  backgroundJobs: 'null is also a job in another status than the one asked for, which the dispatcher expects',
  embeddingStatus: 'bookkeeping of a vector: what it is about may go at any time, and the sweep prunes it',
  memoryExtractionCursors: 'bookkeeping of a chat: it goes with the chat',
  memories: 'written under the character\'s memory lock, by the admission core, after a read under the same lock',
  docMountFileLinks: 'the index of files: S1.P12 settles its writes',
  docMountBlobs: 'the index of files: S1.P12 settles its writes',
  docMountFolders: 'the index of files: S1.P12 settles its writes',
  helpDocs: 'made and changed by the start-up sync alone',
  terminalSessions: 'the end of a session is noted for a chat that may have gone, and nobody is told of it',
}

/** Methods whose null does not mean "gone": a failed write as well (S1.P12), and a counter that may fail quietly (S1.P13). */
const OTHER_METHODS: ReadonlySet<string> = new Set(['updateMessage', 'recordApiKeyUsage'])

const because = (reason: string, places: Readonly<Record<string, number>>): Record<string, Allowance> =>
  Object.fromEntries(Object.entries(places).map(([place, matches]) => [place, { reason, matches }]))

const TURN = 'lib/services/chat-message'

/** Where the answer may be dropped, and how often. Each group has one reason, true of every place in it. */
const ALLOWED: Readonly<Record<string, Allowance>> = {
  ...because('the bookkeeping of a turn in progress, whose reply is what is reported: it goes with the chat', {
    [`${TURN}/courier-transport.service.ts`]: 1,
    [`${TURN}/message-finalizer.service.ts#closePersistedReply`]: 1,
    [`${TURN}/native-tool-loop.service.ts`]: 1,
    [`${TURN}/orchestrator.service.ts`]: 1,
    [`${TURN}/turn-holds.service.ts`]: 3,
    [`${TURN}/turn-orchestrator.service.ts`]: 4,
    [`${TURN}/turn-outcome.service.ts`]: 1,
    [`${TURN}/turn-preparation.service.ts`]: 1,
    [`${TURN}/turn-tools.service.ts`]: 1,
    'lib/chat/turn-manager/cycle-order.ts#persist': 1,
    'lib/storyteller/round.service.ts#abandonStorytellerRound': 1,
    'lib/storyteller/round.service.ts#runStorytellerRound': 1,
  }),
  ...because('a cache of the chat, made again when it is missing: it goes with the chat', {
    [`${TURN}/compression-cache.service.ts`]: 4,
    'lib/chat/context/turn-scene-state.ts': 1,
    'lib/memory/recall/deliver.ts': 1,
    'lib/services/system-prompt-compiler/compiler.ts#writeStacks': 1,
  }),
  ...because('moves the date of a chat whose lines have just been written, and changes nothing else', {
    [`${TURN}/regenerate-swipe.service.ts`]: 1,
    'server/routes/v1/chats/[id]/actions/bulk.ts': 1,
    'server/routes/v1/messages/[id]/route.ts': 3,
  }),
  ...because('takes away or clears what a record that has gone no longer has', {
    'lib/chat/context-summary.ts#withdrawUnderLock': 1,
    'lib/chat-documents/document-mode.ts#refreshDocumentMode': 2,
    'lib/services/dangerous-content/manual-flip.ts#applyConciergeFlip': 1,
    'server/routes/v1/characters/[id]/scenarios/route.ts': 1,
    'server/routes/v1/projects/[id]/actions/project-crud.ts#handleDeleteProject': 1,
    'server/routes/v1/tags/[id]/route.ts': 4,
  }),
  ...because('nobody asked for it: a repair at start-up or after a failure, told only to the log', {
    'lib/background-jobs/handlers/autonomous-run-start.ts#beginAutonomousRun': 1,
    'lib/chat-documents/store-ref.ts#reconcileChatDocumentStores': 2,
    'lib/startup/rekey-project-roleplay-template-pointers.ts': 1,
    'lib/startup/seed-initial-data.ts#seedAvatars': 1,
    'lib/startup/settle-legacy-file-references.ts#rewriteProjectBackgrounds': 1,
    [`${TURN}/autonomous-room.service.ts#reconcileAutonomousRunsAtStartup`]: 1,
    [`${TURN}/autonomous-room.service.ts#reconcileFailedAutonomousTurn`]: 1,
  }),
  ...because('the function that the callback is given to looks at its answer', {
    'lib/import/quilltap-import/reconcile.ts#reconcileRelationships': 5,
    'lib/pascal/side-effects.ts#applyWriteEffects': 4,
  }),
  'lib/import/quilltap-import/reconcile.ts#discardScaffoldVault':
    'the name of a vault whose placeholder has just gone; the import has reported the vault itself',
  'lib/mount-index/character-vault.ts#linkCharacterToVault': 'reads the row again and throws when the link is not on it',
  'server/routes/v1/chats/[id]/actions/documents.ts#handleWriteDocument':
    'the document is saved; its entry says only that it is open in this chat',
}

// ─── The calls ───────────────────────────────────────────────────────────────

const repositories = createRepositories() as unknown as Record<string, object>

/** Whether `<repoKey>.<method>` changes a row and answers null when there is none. A repository handed in as `repo` is taken for a plain one. */
function changesARow(repoKey: string, method: string): boolean {
  if (Object.hasOwn(OTHER_TABLES, repoKey) || OTHER_METHODS.has(method)) return false
  const className = repoKey === 'repo' ? 'ConnectionProfilesRepository' : repositories[repoKey]?.constructor.name
  return classifyRepositoryMethod(repoKey, method) === 'write' && !/^(create|upsert)/.test(method) && mayAnswerNull(className, method)
}

function isUpdate(node: ts.Node): node is ts.CallExpression {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const holder = node.expression.expression
  const repoKey = ts.isPropertyAccessExpression(holder) ? holder.name.text : ts.isIdentifier(holder) ? holder.text : null
  return repoKey !== null && (Object.hasOwn(repositories, repoKey) || repoKey === 'repo') && changesARow(repoKey, node.expression.name.text)
}

// ─── What becomes of the answer ──────────────────────────────────────────────

const isNull = (node: ts.Node): boolean => node.kind === ts.SyntaxKind.NullKeyword
const EQUALITY = new Set([
  ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
])
const isFunctionValue = (node: ts.Node): boolean => ts.isArrowFunction(node) || ts.isFunctionExpression(node)

/** `answered`: tested or handed on. `lost`: dropped or replaced. Else the variable that holds it. */
type Fate = 'answered' | 'lost' | ts.Identifier

function fateOf(value: ts.Node): Fate {
  const parent = value.parent
  if (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent)) return fateOf(parent)
  if (ts.isExpressionStatement(parent) || ts.isVoidExpression(parent)) return 'lost'
  if (ts.isVariableDeclaration(parent)) return ts.isIdentifier(parent.name) ? parent.name : 'lost'
  if (ts.isBinaryExpression(parent)) {
    if (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return ts.isIdentifier(parent.left) ? parent.left : 'answered'
    if (EQUALITY.has(parent.operatorToken.kind)) return isNull(parent.left) || isNull(parent.right) ? 'answered' : 'lost'
    // `a && b`, `a || b`, `a ?? b`: b is the value of the whole, and a stands or falls by the operator.
    if (parent.right === value) return fateOf(parent)
    return parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ? 'answered' : 'lost'
  }
  if (ts.isConditionalExpression(parent)) return parent.condition === value ? 'answered' : fateOf(parent)
  if (ts.isPrefixUnaryExpression(parent) || ts.isIfStatement(parent)) return 'answered'
  if (ts.isPropertyAccessExpression(parent)) {
    // `.catch(…)` and `.finally(…)` hand the answer on; any other member is read as if there were a row.
    const settles = ['catch', 'finally'].includes(parent.name.text) && ts.isCallExpression(parent.parent)
    return settles ? fateOf(parent.parent) : 'lost'
  }
  if (isFunctionValue(parent)) return ts.isCallExpression(parent.parent) ? fateOf(parent.parent) : 'answered'
  if (ts.isReturnStatement(parent)) {
    let holder: ts.Node = parent
    while (!ts.isFunctionLike(holder)) holder = holder.parent
    return isFunctionValue(holder) && ts.isCallExpression(holder.parent) ? fateOf(holder.parent) : 'answered'
  }
  // An argument: `stillThere(…)`, `Boolean(…)`. A list of them for `Promise.all` is a list nobody reads one by one.
  if (ts.isCallExpression(parent)) return parent.expression.getText() === 'Promise.all' ? fateOf(parent) : 'answered'
  return 'lost'
}

/** Whether anything after `name` in its block tests it, hands it on or returns it. */
function isTested(name: ts.Identifier): boolean {
  let scope: ts.Node = name
  while (!ts.isBlock(scope) && !ts.isCaseClause(scope) && !ts.isSourceFile(scope)) scope = scope.parent
  // Assigned to a variable of an outer block: the function is its scope.
  if (!ts.isVariableDeclaration(name.parent)) while (!ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent
  return nodesWhere(scope, (node) => ts.isIdentifier(node) && node.text === name.text && node.pos > name.pos
    && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    && !(ts.isPropertyAssignment(node.parent) && node.parent.name === node))
    .some((use) => !ts.isVariableDeclaration(use.parent) && !ts.isShorthandPropertyAssignment(use.parent)
      && !ts.isPropertyAssignment(use.parent) && !ts.isCallExpression(use.parent) && fateOf(use) === 'answered')
}

function lostAnswers(file: FenceFile): Hit[] {
  return nodesWhere(file.ast(), isUpdate)
    .filter((call) => {
      const fate = fateOf(call)
      return fate === 'lost' || (fate !== 'answered' && !isTested(fate))
    })
    .map((call) => ({ ...hitAt(file, call.getStart(), call.getWidth()), within: enclosingFunction(file, call.getStart()) }))
}

defineFence({
  name: 'an update whose answer nobody looks at',
  door: '`stillThere(await repos.x.update(…), \'The chat\')`, or a test of the answer for null: null is a row that has gone, and nothing was written',
  roots: ['lib', 'server'],
  exclude: [
    // The repositories hand the answer on to their callers.
    `${REPOSITORIES}/`,
    // A job runs in the child, where an update is buffered and answers nothing.
    // The start of a run is the parent's.
    /^lib\/background-jobs\/handlers\/(?!autonomous-run-start\.ts)/,
  ],
  sees: ['server/routes/v1/chats/[id]/actions/agent-mode.ts', 'lib/services/chat-message/autonomous-room.service.ts'],
  find: lostAnswers,
  allowed: ALLOWED,
  catches: [
    'async function f(repos) { await repos.chats.update(id, {}) }',
    'async function f(repos) { void repos.chats.update(id, {}).catch(report) }',
    'async function f(repos) { const updated = await repos.chats.update(id, {}); return ok(updated) }',
    'async function f(repos) { const updated = await repos.chatDocuments.update(id, {}); const result = updated ?? doc; return ok(result) }',
    'async function f(repos) { return ok((await repos.chats.update(id, {})) || chat) }',
    'async function f(repos) { return ok((await repos.chats.update(id, {}))?.title) }',
    'async function f(repos) { await withLock(id, () => repos.chats.addTag(id, tag)) }',
    'async function f(repos) { await withLock(id, async () => { return repos.chats.update(id, {}) }) }',
    'async function f(repos) { await Promise.all(ids.map((id) => repos.tags.update(id, {}))) }',
    'async function f(repo) { await repo.update(id, {}) }',
  ],
  passes: [
    'async function f(repos) { stillThere(await repos.chats.update(id, {}), "The chat") }',
    'async function f(repos) { if (!(await repos.chats.update(id, {}))) return notFound() }',
    'async function f(repos) { if ((await repos.chats.update(id, {})) !== null) count++ }',
    'async function f(repos) { const updated = await repos.chats.update(id, {}); if (!updated) return notFound(); return ok(updated) }',
    'async function f(repos) { const updated = await repos.chats.update(id, {}); if (updated === null) return gone() }',
    'async function f(repos) { return repos.chats.update(id, {}) }',
    'async function f(repos) { if (await withLock(id, () => repos.chats.update(id, {}))) count++ }',
    'async function f(repos) { await repos.chats.findById(id); await repos.chats.updateMessage(id, line, {}) }',
  ],
})

it('knows the methods it is about', () => {
  for (const [repoKey, method] of [['chats', 'update'], ['chats', 'updateParticipant'], ['tags', 'update'], ['characters', 'updateScenario'], ['groups', 'update'], ['storytellerRounds', 'markClosed']]) {
    expect([repoKey, method, changesARow(repoKey, method)]).toEqual([repoKey, method, true])
  }
  // One answers with a boolean, one with nothing.
  expect(changesARow('docMountLinkMeta', 'addTag')).toBe(false)
  expect(changesARow('historySweepCursors', 'setCursor')).toBe(false)
})

it.each(Object.entries(OTHER_TABLES))('leaves %s out for a reason, and it is a repository', (repoKey, reason) => {
  expect(repositories).toHaveProperty(repoKey)
  expect(reason.split(' ').length).toBeGreaterThan(3)
})
