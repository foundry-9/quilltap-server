/**
 * An export is whole or it fails (refactor 5.1, S14 §5.2; "Export exclusions" in
 * docs/developer/rules/data-and-jobs.md). It has nobody to warn while it
 * streams, so a read that fails must end it, and a damaged row that a list
 * leaves out must be counted in the file. What may be left off is on the list of
 * `readOr` (`read-or-chokepoint.test.ts`).
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'
import { nodesWhere, repositoryMethodCalled } from '../../../helpers/repository-calls'

const WRITER = 'lib/export/ndjson-writer.ts'
const LIBRARY = 'lib/export/library-files.ts'

const hit = (file: FenceFile, node: ts.Node): Hit => hitAt(file, node.getStart(), node.getWidth())

/** A `catch` that never throws, or a `.catch(…)` on a promise. */
function goesOn(node: ts.Node): boolean {
  if (ts.isCatchClause(node)) return nodesWhere(node.block, ts.isThrowStatement).length === 0
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'catch'
}

defineFence({
  name: 'a catch in an export that goes on',
  door: 'nothing: let it throw. A damaged row goes through `LeftOut` or `unlessDamaged` (lib/export/left-out.ts), and a hint that may be missing through `readOr`',
  roots: ['lib/export'],
  sees: [WRITER, LIBRARY, 'lib/export/left-out.ts'],
  find: (file) => nodesWhere(file.ast(), goesOn).map((node) => hit(file, node)),
  allowed: {
    [WRITER]: { matches: 3, reason: 'the byte stream around the export: it hands the error to its reader, or is being closed' },
    'lib/export/quilltap-export-service.ts': { matches: 1, reason: 'the size of the vaults in the preview, which is only shown' },
  },
  catches: [
    'try { rows = await repos.chatInforms.findByChatId(id) } catch (error) { logger.warn("no informs", { error }) }',
    'const rows = await repos.chats.getMessages(id).catch(() => [])',
  ],
  passes: ['try { return await read() } catch (error) { if (!isInvalidRowError(error)) throw error; return null }'],
})

/** The finders of several rows. One that validates its rows leaves the damaged ones out and tells only the log. */
const LIST_FINDER = /^(?:findAll\w*|getMessages|getPluginDataMap|find\w*By(?:Chat|Character|Group|Project|MountPoint|Owner)Id|findBy\w*Ids\w*)$/

defineFence({
  name: 'a list in an export that leaves damaged rows out unseen',
  door: 'the repository\'s `readEvery…`, through `leftOut.rows(…)`',
  roots: [WRITER, LIBRARY],
  sees: [WRITER, LIBRARY],
  find: (file) => nodesWhere(file.ast(), (node) => LIST_FINDER.test(repositoryMethodCalled(node) ?? '')).map((node) => hit(file, node)),
  allowed: {
    [WRITER]: {
      matches: 8,
      reason: 'the joined reads of documents and links, and the outfit and avatar ledgers, validate nothing, so they leave nothing out; a garment is also in the vault as its document; a cursor that is lost is only read again',
    },
    [LIBRARY]: { matches: 1, reason: 'the joined read of links, which validates nothing' },
  },
  catches: [
    'const informs = await repos.chatInforms.findByChatId(id)',
    'const messages = await getRepositories().chats.getMessages(id)',
    'const tags = await repos.tags.findAll()',
  ],
  passes: [
    "const informs = leftOut.rows('chat_inform', await repos.chatInforms.readEveryOfChat(id), of)",
    "const chat = await leftOut.one('chat', () => repos.chats.findById(id))",
  ],
})
