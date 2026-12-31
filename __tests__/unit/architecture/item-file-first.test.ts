/**
 * An item's file goes first, and what names it only after (refactor 5.1, S11.P9).
 * A garment taken off everyone before its delete failed, and one answered as deleted
 * while its file was still there, were the faults (L214, L215).
 *
 * Both fences read each function by itself. In the first, a delete counts when it is
 * awaited and stands on the only way to the clearing: not in a branch or a loop, nor in
 * a `try` whose `catch` goes on. What they do not see: whether the answer of the
 * delete was looked at; a clearing through raw SQL, a whole-row write of a chat, or a
 * function with another name; and a delete written in a function whose name does not
 * begin with `delete`; a delete behind `&&`, `||` or `??` counts as none, and so does
 * one whose failure is caught in place, but one caught inside a helper does not show;
 * and whether the files that a delete names are the right ones, or are any. An archetype's instances are not a name to clear: they are
 * baked before it goes, on purpose, and linked again when it stays. The behaviour is
 * held by `item-delete-failed.integration.test.ts`.
 */

import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence'

/** What clears the names of an item: worn slots and the ledger, carried sets, held letters, pictures. */
const CLEARS = /^(?:cleanupEquippedRefs|removeEquippedItemFromAllChats|dropCarriedByEveryone|dropCarriedEverywhere|removeEquippedInventoryId|deleteByItemIds|deleteHeldMailForDisguises|cleanup(?:Item|InventoryItem|AtlasEntry|Disguise)Images)$/
/** What takes the item's file away, or writes it as archived. */
const FILE_WRITTEN = /^(?:delete|updateInventoryItem|setInventoryItemArchived|transferInventoryItem)$/
/** What writes an item folder again. */
const PROJECTS = /^(?:project|projectScanned|projectVaultWardrobe|projectArrayIntoVaultFolder)$/

interface Call { node: ts.CallExpression; name: string; on: string; at: number; width: number; within: string | undefined }

function callsIn(file: FenceFile): Call[] {
  const found: Call[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
      if (CLEARS.test(name) || FILE_WRITTEN.test(name) || PROJECTS.test(name) || name === 'assertFilesRemoved') {
        // An optional call may be no call at all.
        const optional = ts.isCallChain(node)
        const on = !optional && ts.isPropertyAccessExpression(callee) ? callee.expression.getText() : ''
        found.push({ node, name, on, at: node.getStart(), width: node.getWidth(), within: enclosingFunction(file, node.getStart()) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return found
}

const SHORT_CIRCUIT = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken])
const holds = (outer: ts.Node, inner: ts.Node): boolean => outer.pos <= inner.pos && inner.end <= outer.end
const leaves = (block: ts.Block | undefined): boolean => {
  const last = block?.statements[block.statements.length - 1]
  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
}

/** Has `write` been awaited, without an error, whenever `clear` runs? */
function comesFirst(write: ts.Node, clear: ts.Node): boolean {
  if (write.end > clear.getStart()) return false
  // A clearing in the `catch` or the `finally` of the delete's own `try` runs when the delete failed.
  for (let at = clear; at.parent; at = at.parent) {
    if (ts.isTryStatement(at.parent) && at !== at.parent.tryBlock && holds(at.parent.tryBlock, write)) return false
  }
  let awaited = false
  for (let at = write; at.parent && !holds(at.parent, clear); at = at.parent) {
    const outer = at.parent
    if (ts.isAwaitExpression(outer)) awaited = true
    if (ts.isFunctionLike(outer) || ts.isIterationStatement(outer, false) || ts.isCatchClause(outer) || ts.isCaseOrDefaultClause(outer)) return false
    if (ts.isPropertyAccessExpression(outer) && outer.name.text === 'catch') return false
    if (ts.isBinaryExpression(outer) && at === outer.right && SHORT_CIRCUIT.has(outer.operatorToken.kind)) return false
    if (ts.isIfStatement(outer) && at !== outer.expression) return false
    if (ts.isConditionalExpression(outer) && at !== outer.condition) return false
    if (ts.isTryStatement(outer) && outer.catchClause && !leaves(outer.catchClause.block)) return false
  }
  return awaited
}

const hit = (file: FenceFile, call: Call): Hit => ({ ...hitAt(file, call.at, call.width), within: call.within })

defineFence({
  name: 'what names an item is changed before its file',
  door: 'the item location\'s `delete` (or the archive) first, and the clearing after it has answered',
  roots: ['lib', 'server'],
  sees: [
    'lib/wardrobe/routes/wardrobe-route-factory.ts',
    'lib/inventory/item-mutations.ts',
    'lib/inventory/routes/inventory-route-factory.ts',
    'lib/tools/handlers/inventory-archive-handler.ts',
    'lib/disguises/item-mutations.ts',
    'lib/atlas/item-mutations.ts',
  ],
  find: (file) => {
    if (!/cleanup|dropCarried|removeEquipped|deleteByItemIds|deleteHeldMail/.test(file.text)) return []
    const calls = callsIn(file)
    // A location's delete, never a Map's.
    const writes = calls.filter(({ name, on }) => FILE_WRITTEN.test(name) && (name !== 'delete' || /location$/i.test(on)))
    return calls
      .filter((call) => CLEARS.test(call.name) && !writes.some((write) => write.within === call.within && comesFirst(write.node, call.node)))
      .map((call) => hit(file, call))
  },
  allowed: {
    'lib/wardrobe/item-route-steps.ts#cleanupEquippedRefs': 'the clearing itself; its callers are what this fence reads',
    'lib/inventory/equip.ts#dropCarriedEverywhere': 'the clearing itself; its callers are what this fence reads',
    'lib/inventory/equip.ts#dropCarriedByEveryone': 'the clearing itself; its callers are what this fence reads',
    'lib/wardrobe/folder-filing.ts#takeBack': 'drops the pictures of copies that have ids of their own, less those it could not remove',
    'lib/mount-index/item-family-images.ts#cleanup': 'the picture clearing itself; its callers are what this fence reads',
    'lib/wardrobe/transfers.ts#cleanup': 'drops the pictures of a refused copy, which has an id of its own that nothing names',
    'lib/inventory/transfers.ts#cleanup': 'drops the pictures of a refused copy, which has an id of its own that nothing names',
    'lib/atlas/transfers.ts#cleanup': 'drops the pictures of a refused copy, which has an id of its own that nothing names',
    'lib/background-jobs/host/undone-work.ts#dropMissingItems': 'clears the names of an item that has no file: it has just been looked for, in every store',
    'lib/disguises/transfers.ts#cleanup': 'drops the pictures of a refused copy, which has an id of its own that nothing names',
  },
  catches: [
    'async function DELETE() { await cleanupEquippedRefs(repos, id); await location.delete([id]) }',
    'async function DELETE() { void location.delete([id]); await cleanupEquippedRefs(repos, id) }',
    'async function DELETE() { if (own) await location.delete([id]); await repos.wardrobeWear.deleteByItemIds([id]) }',
    'async function DELETE() { try { await location.delete([id]) } catch (e) { log(e) } await repos.chats.removeEquippedInventoryId(chat, who, id) }',
    'async function DELETE() { own && (await location.delete([id])); await cleanupEquippedRefs(repos, id) }',
    'async function DELETE() { await location?.delete([id]); await cleanupEquippedRefs(repos, id) }',
    'async function DELETE() { await location.delete([id]).catch(() => []); await cleanupEquippedRefs(repos, id) }',
    'async function DELETE() { try { await location.delete([id]) } finally { await cleanupEquippedRefs(repos, id) } }',
    'async function DELETE() { try { await location.delete([id]) } catch (e) { await cleanupEquippedRefs(repos, id); throw e } }',
    'async function remove() { seen.delete(id); await dropCarriedByEveryone(repos, id); await location.delete([id]) }',
  ],
  passes: [
    'async function DELETE() { await location.delete([id]); await cleanupEquippedRefs(repos, id) }',
    'async function DELETE() { let ok; try { ok = (await location.delete([id])).length > 0 } catch (e) { return no(e) } await cleanupEquippedRefs(repos, id) }',
    'async function handleUpdate() { const r = await updateInventoryItem(repos, at, r0, body); if (r) await dropCarriedByEveryone(repos, id) }',
  ],
})

defineFence({
  name: 'an item delete that does not say which files go, or ask whether they went',
  door: '`filesOfItems` as the projection\'s `removing` or `removeFirst`, and `assertFilesRemoved(notRemoved, files)` after it',
  roots: ['lib/mount-index', 'lib/wardrobe', 'lib/inventory', 'lib/atlas', 'lib/disguises'],
  sees: ['lib/mount-index/item-store.ts', 'lib/wardrobe/vault-writes.ts'],
  find: (file) => {
    const calls = callsIn(file)
    return calls
      .filter((call) => PROJECTS.test(call.name) && /^delete/.test(call.within ?? '')
        && !(/\bremov(?:ing|eFirst)\b(?!\s*:\s*undefined)/.test(call.node.getText())
          && calls.some((asked) => asked.name === 'assertFilesRemoved' && !/,\s*\[\s*\]\s*\)$/.test(asked.node.getText()) && asked.within === call.within && asked.at > call.at)))
      .map((call) => hit(file, call))
  },
  catches: [
    'async function deleteInMount() { await projectScanned(mount, scan, rest, { removing: files }); return removed }',
    'async function deleteInMount() { const { notRemoved } = await projectScanned(mount, scan, rest); assertFilesRemoved(notRemoved, paths) }',
    'async function deleteInMount() { const { notRemoved } = await projectScanned(mount, scan, rest, { removing: undefined }); assertFilesRemoved(notRemoved, files) }',
    'async function deleteInMount() { const { notRemoved } = await projectScanned(mount, scan, rest, { removing: files }); assertFilesRemoved(notRemoved, []) }',
  ],
  passes: ['async function deleteInMount() { const { notRemoved } = await projectScanned(mount, scan, rest, { removing: files }); assertFilesRemoved(notRemoved, files) }'],
})
