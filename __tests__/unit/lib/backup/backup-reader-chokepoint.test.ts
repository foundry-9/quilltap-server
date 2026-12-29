/**
 * A backup reads the repositories through `BackupReader` alone
 * (`lib/backup/backup-reader.ts`), which names what could not be read and what
 * was left out. A read beside it would leave a gap that no manifest tells of,
 * and a Replace restore would then lose the data without asking (L265).
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'
import { nodesWhere, repositoryMethodCalled } from '../../../helpers/repository-calls'

const SERVICE = 'lib/backup/backup-service.ts'
const OWNED = 'lib/backup/owned-rows.ts'

const hit = (file: FenceFile, node: ts.Node): Hit => hitAt(file, node.getStart(), node.getWidth())

/** The enumerators of `owned-rows.ts` and the best-effort reader of cursors: reads by another name. */
const READS_BY_NAME = /^(?:readOwned\w+|readAllLlmLogs|withBundleCursorFields|listArchiveBundles)$/

const isRead = (node: ts.Node): boolean => repositoryMethodCalled(node) !== null
  || (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && READS_BY_NAME.test(node.expression.text))

/** Inside a function handed to `reader.rows`, `reader.every`, `reader.rowsOf` or `reader.rowsHeldBy`. */
function inReader(node: ts.Node): boolean {
  for (let child = node; child.parent; child = child.parent) {
    const { parent } = child
    if (ts.isFunctionLike(child) && ts.isCallExpression(parent) && parent.arguments.includes(child as ts.Expression)
      && /^reader\.(?:rows|every|rowsOf|rowsHeldBy)$/.test(parent.expression.getText())) return true
  }
  return false
}

defineFence({
  name: 'a read of the backup outside its reader',
  door: '`reader.rows(PARTS.x, () => …)`, or `rowsOf` for what hangs on a chat or a character (lib/backup/backup-reader.ts)',
  roots: [SERVICE],
  sees: [SERVICE],
  find: (file) => nodesWhere(file.ast(), (node) => isRead(node) && !inReader(node)).map((node) => hit(file, node)),
  catches: [
    'async function f() { const tags = await repos.tags.findAll() }',
    'async function f() { const tags = await reader.rows(PARTS.tags, everyTag); return repos.tags.readEvery() }',
    'async function f() { await reader.rows(PARTS.tags, await getRepositories().tags.readEvery()) }',
    'async function f() { const logs = await readAllLlmLogs() }',
    'async function f() { return Promise.all(chats.map((chat) => repos.chats.getMessages(chat.id))) }',
  ],
  passes: [
    'async function f() { return reader.rows(PARTS.tags, () => repos.tags.readEvery()) }',
    'async function f() { return reader.rowsHeldBy(PARTS.sceneCloses, owners, chatIdOf, () => repos.chatSceneCloses.readEvery()) }',
    'async function f() { return reader.rowsOf(PARTS.messages, owners, (id) => repos.chats.readEveryEvent(id)) }',
    'async function f() { return (await reader.every(PARTS.characters, () => readOwnedCharacters())) ?? none }',
  ],
})

defineFence({
  name: 'a read for the backup that hides what it leaves out',
  door: '`readEvery` or one of its kin (lib/database/repositories/every-row.ts), which names the rows left out and throws when the read fails',
  roots: [SERVICE, OWNED],
  sees: [SERVICE, OWNED],
  find: (file) => nodesWhere(file.ast(), (node) => {
    const method = repositoryMethodCalled(node)
    return method !== null && !/^readEvery(?:[A-Z]|$)/.test(method)
  }).map((node) => hit(file, node)),
  catches: [
    'async function f() { return reader.rows(PARTS.tags, async () => ({ rows: await repos.tags.findAll(), skipped: [] })) }',
    'async function f() { return getRepositories().projects.findAllRawOrThrow() }',
  ],
  passes: ['async function f() { for await (const page of getRepositories().llmLogs.readEveryInBatches(size)) add(page) }'],
})
