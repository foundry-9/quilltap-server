/**
 * Once a file has been deleted, moved, written or linked, a step that fails after
 * that must not report the change as failed (refactor 5.1, S9.P2). It goes through
 * `afterChange` (`lib/mount-index/after-change.ts`).
 *
 * The steps looked for are those that throw when the index cannot be read or
 * changed: a strict read, a change of a folder-backed store's index, and any
 * function that makes one of these unguarded. "After" is: further on in the same
 * function, and not on another branch. A `try` whose `catch` throws nothing is as
 * good as the door, and so is a `.catch(…)`. One with the change in it as well is not:
 * its answer is the failure of both.
 */

import ts from 'typescript'

import { defineFence, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

/** Calls that change a file, on disk or in a database-backed store, or move an entry. */
const CHANGES = new Set([
  'moveFileOnDisk', 'moveFolderOnDisk', 'unlinkUnchanged', 'writeFileAtomic', 'writeOverFile', 'moveResolvedFile', 'deleteResolvedFile', 'writeFileWithMtimeCheck',
  'deleteAtDest', 'deleteAtSource', 'writeFsFileBytes', 'writeDestBytes', 'hardLinkDbToDb',
  'copyDatabaseFile', 'moveDatabaseFile', 'deleteDatabaseDocument', 'moveLink', 'addLinkAt', 'deleteWithGC', 'updateLinkLocation', 'moveHeldUpload',
  'moveFile', 'copyFile', 'linkFile', 'deleteFile', 'storeMountFile', 'renameDocument', 'deleteDocument', 'createDocument', 'writeDocument',
  'removeStoredLink', 'deleteStoredFiles',
])
const FS_CHANGES = /^(?:fs|fsPromises)\.(?:promises\.)?(?:unlink|rename|writeFile|copyFile|link|rm|rmdir)$/
/** Calls that throw when the index cannot be read or changed, and that a file can import. */
const THROWS = [
  'withStrictRepositoryFailures', 'changeFolderStoreIndex', 'updateLinkLocation', 'settleWrittenPlace', 'removeMountFile', 'findByIdsWithContentOrThrow',
  'findHeldUpload', 'findUploadHoldingPath', 'findUploadApartFromDisk', 'findUploadBesideFile', 'findUploadHiddenBy', 'uploadUnderWrite',
  'findIndexedEntry', 'findFileEntry', 'isUploadWithoutFile', 'assertNoUploadAlong', 'assertNoUploadAbove',
  'destExists', 'captionTargetAt', 'captionTargetAfterMove',
]

const nameOf = (call: ts.CallExpression): string =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : call.expression.getText()

const isChange = (call: ts.CallExpression): boolean =>
  FS_CHANGES.test(call.expression.getText()) || (CHANGES.has(nameOf(call)) && !/^fs\w*\./.test(call.expression.getText()))

const ancestorsOf = (node: ts.Node): ts.Node[] => {
  const found: ts.Node[] = []
  for (let at: ts.Node | undefined = node; at; at = at.parent) found.push(at)
  return found
}

/**
 * The innermost function with a name of its own; a callback belongs to the one it
 * stands in, and a route's handler goes by the constant it is part of.
 */
function functionOf(node: ts.Node): { node: ts.Node; name: string } | null {
  let outermost: ts.Node | null = null
  for (const at of ancestorsOf(node)) {
    if (outermost && ts.isVariableDeclaration(at)) return { node: outermost, name: at.name.getText() }
    if (!ts.isFunctionLike(at)) continue
    outermost = at
    if (at.name) return { node: at, name: at.name.getText() }
    if (ts.isVariableDeclaration(at.parent) && at.parent.initializer === at) return { node: at, name: at.parent.name.getText() }
  }
  return null
}

const throwsIn = (node: ts.Node): boolean => ts.isThrowStatement(node) || (ts.forEachChild(node, throwsIn) ?? false)

/** Whether a failure of the call ends there: the door, a `.catch(…)`, or a `try` whose `catch` throws nothing. */
function isGuarded(call: ts.Node, within: ts.Node, change?: ts.Node): boolean {
  let below: ts.Node = call
  const aroundChange = new Set(change ? ancestorsOf(change) : [])
  for (const at of ancestorsOf(call).slice(1)) {
    if (ts.isTryStatement(at) && !aroundChange.has(at) && at.tryBlock === below && at.catchClause && !throwsIn(at.catchClause)) return true
    if (ts.isCallExpression(at) && at.expression !== below && ['afterChange', 'runDetached'].includes(nameOf(at))) return true
    if (ts.isPropertyAccessExpression(at) && at.name.text === 'catch') {
      const handler = ts.isCallExpression(at.parent) ? at.parent.arguments[0] : undefined
      if (handler && !throwsIn(handler)) return true
    }
    if (at === within) return false
    below = at
  }
  return false
}

const leaves = (block: ts.Node): boolean => {
  const last = ts.isBlock(block) ? block.statements.at(-1) : undefined
  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
}

/** Whether control can come from the change to the step. */
function comesAfter(change: ts.Node, step: ts.Node): boolean {
  if (step.getStart() <= change.getStart() || step.end <= change.end) return false
  const above = new Set(ancestorsOf(step))
  const path = ancestorsOf(change)
  const meet = path.findIndex((node) => above.has(node))
  const common = path[meet]
  const own = path[meet - 1]
  const other = ancestorsOf(step)[ancestorsOf(step).indexOf(common) - 1]
  if (ts.isIfStatement(common) && own === common.thenStatement && other === common.elseStatement) return false
  if (ts.isConditionalExpression(common) && own === common.whenTrue && other === common.whenFalse) return false
  if (ts.isCaseBlock(common)) return false
  // `return remove()`, and a branch that ends in a `return` or a `throw`.
  return !path.slice(0, meet).some((node) => ts.isReturnStatement(node) || leaves(node))
}

function stepsAfterAChange(file: FenceFile): Hit[] {
  const calls: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(file.ast())

  // A function of this file that makes such a call unguarded throws as well.
  const throwing = new Set(THROWS)
  for (let grew = true; grew;) {
    grew = false
    for (const call of calls) {
      const within = functionOf(call)
      if (!within || throwing.has(within.name) || !throwing.has(nameOf(call)) || isGuarded(call, within.node)) continue
      throwing.add(within.name)
      grew = true
    }
  }

  const hits: Hit[] = []
  for (const step of calls) {
    const within = functionOf(step)
    if (!within || !throwing.has(nameOf(step))) continue
    if (calls.some((change) => isChange(change) && functionOf(change)?.node === within.node && comesAfter(change, step) && !isGuarded(step, within.node, change))) {
      hits.push({ ...hitAt(file, step.getStart(), step.getWidth()), within: within.name })
    }
  }
  return hits
}

defineFence({
  name: 'a step that follows a change already made',
  door: '`afterChange(…)` (`lib/mount-index/after-change.ts`) around the step, so that its failure is not taken for a failure of the change',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories/'],
  sees: [
    'lib/mount-index/file-ops.ts', 'lib/mount-index/folder-ops.ts', 'lib/mount-index/folder-store-index.ts',
    'lib/documents/core/move.ts', 'lib/files/delete-stored-file.ts', 'server/routes/v1/mount-points/[id]/files/[...path]/route.ts',
  ],
  find: stepsAfterAChange,
  allowed: {
    'lib/mount-index/file-ops.ts#deleteAtDest': { matches: 1, reason: 'the upload has the bytes of the file that went, so the path still shows it: the delete is not done, and a second one ends it' },
    'lib/mount-index/folder-ops.ts#deleteFolder': { matches: 1, reason: 'the folder that was to go is still there; its files have been reported and taken out of their uses one by one' },
    'lib/mount-index/folder-ops.ts#moveFolderWithinMount': { matches: 1, reason: 'a folder with no directory is moved by its rows alone, so this is the change itself' },
  },
  catches: [
    'async function remove() { await fs.unlink(abs); await changeFolderStoreIndex({ kind }) }',
    'async function remove() { await deleteAtDest(mp, rel); if (await isAtPath(mp, rel)) throw gone }\nasync function isAtPath() { return withStrictRepositoryFailures(() => links.find(id)) }',
    'async function move() { const moved = await moveFileOnDisk(a, b); if (moved) { await updateLinkLocation({ id }) } }',
    'async function move() { try { await moveFile({ a }); await findFileEntry(store, at) } catch (error) { throw wrapped(error) } }',
    'export const PATCH = handler(async (req) => { await moveFile({ a }); await captionTargetAfterMove(before, id, at) })',
    'async function rename() { try { await moveFile({ a }); await findFileEntry(store, at) } catch (error) { return failure(error) } }',
  ],
  passes: [
    "async function remove() { const link = await findFileEntry(store, at); await fs.unlink(abs); await afterChange('drop its entry', {}, () => changeFolderStoreIndex({ kind }), undefined) }",
    'async function remove() { await fs.unlink(abs); try { await changeFolderStoreIndex({ kind }) } catch (error) { logger.warn(error) } }',
    'async function remove() { await fs.unlink(abs); await changeFolderStoreIndex({ kind }).catch((error) => { logger.warn(error) }) }',
    'async function put() { if (isNew) { await fs.writeFile(abs, bytes) } else { await findFileEntry(store, at) } }',
    'async function put() { if (isNew) { await fs.writeFile(abs, bytes); return } await findFileEntry(store, at) }',
  ],
})
