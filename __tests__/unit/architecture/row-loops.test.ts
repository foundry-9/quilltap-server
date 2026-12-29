/**
 * The gate on loops over rows ("Many rows" in docs/developer/rules/data-and-jobs.md).
 *
 * The server is one thread and a repository call is synchronous SQLite behind an
 * `await`, so a plain loop of them lets nothing else in until it ends. A loop
 * over rows whose number a person controls is a `forEachRow`; one over a few
 * things stays as it is and says why it is small.
 *
 * `architecture/row-loops.json` holds what is there:
 * - `small`: the loops that stay, by `file#function`, each with its count and the
 *   reason that they are small.
 * - `unsorted`: loops from before the walker that nobody has judged yet. A count
 *   here only goes down: S13.P24 and S13.P25 empty it. Never add to it.
 * - `ownTurns`: loops that count their rows and call `yieldToEventLoop`
 *   themselves. It only goes down too.
 */

import ts from 'typescript'

import ROW_LOOPS from '../../../architecture/row-loops.json'
import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'
import { nodesWhere, repositoryMethodCalled } from '../../helpers/repository-calls'

const SERVER = ['lib', 'server'] as const
const WALKER = 'lib/utils/for-each-row.ts'

/** Methods that run their callback once for each element. */
const PER_ELEMENT = new Set(['map', 'flatMap', 'forEach'])

/** Whether `parent` runs `child` again and again. What a `for…of` walks, and what a `for` starts from, runs once. */
function repeats(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return child === parent.statement
  if (ts.isForStatement(parent)) return child !== parent.initializer
  if (ts.isWhileStatement(parent) || ts.isDoStatement(parent)) return true
  if (!ts.isCallExpression(parent) || child === parent.expression) return false
  return ts.isPropertyAccessExpression(parent.expression)
    ? PER_ELEMENT.has(parent.expression.name.text)
    : parent.expression.getText() === 'mapLimited'
}

/**
 * Whether a plain loop stands anywhere around a node. A walk inside one does not
 * excuse it: each walk has a clock of its own, and many short ones never owe a turn.
 */
function inPlainLoop(node: ts.Node): boolean {
  for (let child = node; child.parent; child = child.parent) if (repeats(child.parent, child)) return true
  return false
}

const hit = (file: FenceFile, node: ts.Node): Hit => ({
  ...hitAt(file, node.getStart(), node.getWidth()),
  within: enclosingFunction(file, node.getStart()),
})

defineFence({
  name: 'a repository call in a plain loop',
  door: '`forEachRow` or `mapRows` (lib/utils/for-each-row.ts), or one read for all of them. A loop that is always small stays, with its count and the reason under "small" in architecture/row-loops.json',
  roots: SERVER,
  sees: ['lib/services/character-rename.service.ts', 'lib/startup/backfill-character-vaults.ts', 'server/routes/v1/memories/route.ts'],
  find: (file) => (/[rR]epos/.test(file.code)
    ? nodesWhere(file.ast(), (node) => repositoryMethodCalled(node) !== null && inPlainLoop(node)).map((node) => hit(file, node))
    : []),
  allowed: ROW_LOOPS.small,
  baseline: ROW_LOOPS.unsorted,
  catches: [
    'async function f() { for (const id of ids) await repos.chats.findById(id) }',
    'async function f() { for (const id of ids) { try { await repos.chats.findById(id) } catch { failed++ } } }',
    'async function f() { for (let i = 0; i < ids.length; i++) await getRepositories().chats.update(ids[i], {}) }',
    'async function f() { while (await repos.backgroundJobs.claimNext()) go() }',
    'async function f() { await Promise.all(ids.map((id) => repos.chats.findById(id))) }',
    'async function f() { await mapLimited(ids, 4, async (id) => this.repos.chats.findById(id)) }',
    'async function f() { for (const store of stores) await forEachRow(files, (file) => repos.docMountFiles.delete(file.id)) }',
    'async function f() { await forEachRow(chats, async (chat) => { for (const seat of chat.seats) await repos.characters.findById(seat) }) }',
  ],
  passes: [
    'async function f() { await forEachRow(ids, async (id) => { await repos.chats.findById(id) }) }',
    'async function f() { return mapRows(ids, (id) => repos.chats.findById(id)) }',
    'async function f() { for (const chat of await repos.chats.findAll()) count(chat) }',
    'async function f() { for (let rows = await repos.chats.findAll(); rows.length; rows.pop()) count(rows) }',
    'async function f() { const names = (await repos.characters.findAllRaw()).map((row) => row.name) }',
    'async function f() { for await (const page of repos.memories.findByCharacterIdInBatches(id)) add(page) }',
  ],
})

defineFence({
  name: 'a turn of the event loop outside its door',
  door: '`forEachRow` for a loop over rows, and `yieldToEventLoop` (lib/utils/sleep.ts) for one turn anywhere else',
  roots: [...SERVER, 'migrations'],
  exclude: ['lib/utils/sleep.ts'],
  sees: ['lib/startup/backfill-character-vaults.ts', 'migrations/lib/held-markdown-policy.ts'],
  find: [/\bsetImmediate\b/, /\bsetTimeout\s*\(\s*(?:resolve|r|res|done)\s*(?:,\s*0\s*)?\)/, /\bscheduler\s*\.\s*yield\b/],
  allowed: {
    'lib/database/connection-turn.ts': { matches: 1, reason: 'the real timer under a name of its own, for work that must start outside a turn of the connection' },
    'lib/net/safe-fetch.ts': { matches: 1, reason: 'answers a DNS lookup later, as a real one does' },
    'lib/background-jobs/host/job-dispatcher.ts': { matches: 2, reason: 'the check that a transaction gave no turn' },
    'migrations/scripts/normalize-upgraded-schema-v1.ts': { matches: 1, reason: 'a migration that has shipped is left as it is' },
    'migrations/lib/held-markdown-policy.ts': { matches: 1, reason: 'the pass of a migration that has shipped, left as it is' },
  },
  catches: [
    'function yieldToEventLoop(): Promise<void> { return new Promise((resolve) => setImmediate(resolve)) }',
    'if (i % 50 === 0) await new Promise<void>((resolve) => setImmediate(resolve))',
    'await new Promise((r) => setTimeout(r, 0))',
  ],
  passes: ['await yieldToEventLoop()', 'await new Promise((resolve) => setTimeout(resolve, ms))'],
})

defineFence({
  name: 'a loop that gives its turns by itself',
  door: '`forEachRow` (lib/utils/for-each-row.ts), which goes by time: fifty rows may be nothing or half a second',
  roots: SERVER,
  exclude: [WALKER],
  sees: ['lib/database/repositories/chats-search.ops.ts'],
  find: (file) => (/\byieldToEventLoop\b/.test(file.code)
    ? nodesWhere(file.ast(), (node) =>
      ts.isCallExpression(node) && node.expression.getText() === 'yieldToEventLoop' && inPlainLoop(node)).map((node) => hit(file, node))
    : []),
  baseline: ROW_LOOPS.ownTurns,
  catches: [
    'async function f() { for (const row of rows) { go(row); await yieldToEventLoop() } }',
    'async function f() { for (const [i, row] of rows.entries()) { if (i % 50 === 0) await yieldToEventLoop(); go(row) } }',
  ],
  passes: [
    'async function f() { await yieldToEventLoop(); for (const row of rows) go(row) }',
    'async function f() { await forEachRow(rows, go) }',
  ],
})
