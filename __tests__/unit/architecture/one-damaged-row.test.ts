/**
 * One damaged row costs itself (refactor 5.1, S1.P21; "Repositories" in
 * docs/developer/rules/data-and-jobs.md). A single-row read throws for a row
 * that does not validate, so a loop of them gives up the sound rows with it,
 * and so does a loop that calls a helper with such a read in it. The door is
 * `readEach`. A `try` of its own inside the loop, `readOr`, or `readForTier` on a
 * walk over the tiers, keeps the others too; whether it then says what is missing is for the reader of the change,
 * because a gate cannot tell. What the scan does not follow is in
 * `one-row-reads.ts`.
 *
 * The roots are the directories of S1.P21, and the files outside them whose
 * loops its tools run in the strict scope. A later sweep adds its own.
 */

import ts from 'typescript'

import { defineFence, hitAt } from '../../helpers/fence'
import { oneRowReads, stopsAFailure } from '../../helpers/one-row-reads'

const ITERATORS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find', 'reduce'])

/** Whether a node runs once for each of many, with nothing between it and the loop that stops a failure. */
function endsItsLoop(node: ts.Node): boolean {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (stopsAFailure(parent, child)) return false
    if (ts.isCallExpression(parent) && parent.arguments.includes(child as ts.Expression) && ts.isFunctionLike(child)
      && ts.isPropertyAccessExpression(parent.expression) && ITERATORS.has(parent.expression.name.text)) return true
    if (ts.isIterationStatement(parent, false) && parent.statement === child) return true
    if (ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)) return false
  }
  return false
}

defineFence({
  name: 'single-row reads in a loop',
  door: '`readEach` (lib/database/repositories/read-each.ts), and say what its `unread` holds',
  roots: ['lib/tools', 'lib/research', 'lib/pascal', 'lib/console-engine', 'lib/brahma-console', 'lib/search-replace', 'lib/system-tools', 'lib/help-search.ts',
    'lib/photos', 'lib/doc-edit', 'lib/scriptorium',
    'lib/mount-index/document-search.ts', 'lib/mount-index/document-file-search.ts', 'lib/mount-index/document-text-search.ts',
    'lib/mount-index/mount-chunk-cache.ts', 'lib/mount-index/searchable-stores.ts', 'lib/mount-index/tiered-mount-pool.ts'],
  sees: ['lib/photos/chat-gallery.ts', 'lib/tools/handlers/brahma-lookup-handler.ts', 'lib/tools/handlers/self-inventory/builders.ts'],
  find: (file) => oneRowReads(file.rel, file.ast()).filter(endsItsLoop).map((node) => hitAt(file, node.getStart(), node.getWidth())),
  allowed: {
    'lib/research/documents.ts': { reason: 'the stores of the loop are those that this call has just read, so a damaged one is not among them', matches: 1 },
    'lib/tools/handlers/doc-edit/text-handlers.ts': { reason: 'the stores of the loop are those that this call has just read, so a damaged one is not among them', matches: 2 },
    'lib/tools/handlers/self-inventory/builders.ts': { reason: 'the loop passes over a store that `readEach` could not read before it asks for its files', matches: 1 },
    'lib/photos/album-places.ts': { reason: 'both callers search only stores that they have just listed pictures from, so a damaged one is not among them', matches: 1 },
    'lib/photos/photo-link-summary.ts': { reason: 'the strict form, before a delete: with one store unread the summary has to throw; for display it is `readOr`. One read, counted where it is written and where it is called', matches: 2 },
    'lib/photos/save-attribution.ts': { reason: 'not one row for each: the loop looks for the one seat whose vault was chosen, and ends there', matches: 2 },
    'lib/research/pictures.ts': { reason: 'two loops ask one album for its next page, and the third is in `gather`, which catches for each album and names it', matches: 3 },
    'lib/tools/handlers/brahma-lookup-handler.ts': { reason: 'the row is the embedding profile, the same one for every holder of the loop', matches: 1 },
    'lib/tools/handlers/doc-edit/blob-handlers.ts': { reason: 'not one row for each: both paths of the loop are in one store, which this call has just read', matches: 1 },
    'lib/tools/handlers/upsert-annotation-handler.ts': { reason: 'a write: to pass over a note that is unread would add a second one beside it', matches: 2 },
    'lib/tools/handlers/image-generation-handler.ts': {
      reason: 'the depiction guidelines of everyone in a picture hold together: with one unread, none may be used, and S1.P16 makes the picture fail',
      matches: 1,
    },
  },
  catches: [
    "import { isInAlbum } from '@/lib/photos/album-places'\nasync function f() { for (const e of entries) out.push({ kept: await isInAlbum(e, repos) }) }",
    'const nameOf = async (id) => (await repos.projects.findById(id))?.name\nconst names = await Promise.all(ids.map((id) => nameOf(id)))',
    'async function f() { for (const link of links) texts.push(await repos.docMountDocuments.findByFileId(link.fileId)) }',
    'async function f() { for (const id of ids) { try { await repos.chats.findById(id) } catch (error) { throw new Error(id) } } }',
    'async function f() { for (const m of ms) { const g = await repos.groups.findByIdRaw(m.groupId); if (g) names.push(g.name) } }',
    'const rows = await Promise.all(ids.map((id) => repos.characters.findById(id)))',
    'async function f() { try { for (const id of ids) await repos.docMountPoints.findById(id) } catch { return null } }',
    'async function f() { while (id) { id = (await getRepositories().folders.findById(id))?.parentId } }',
  ],
  passes: [
    "import { isInAlbum } from '@/lib/photos/album-places'\nasync function f() { for (const e of entries) out.push(await readOr(false, () => isInAlbum(e, repos), 'a label beside a picture')) }",
    'async function nameOf(id) { try { return (await repos.projects.findById(id))?.name } catch { return id } }\nconst names = await Promise.all(ids.map((id) => nameOf(id)))',
    'async function f() { for (const id of ids) await repos.docMountFileLinks.findByIdWithContent(id) }',
    'const { rows, unread } = await readEach(ids, (id) => repos.groups.findByIdRaw(id))',
    'async function f() { for (const id of ids) { try { await repos.chats.findById(id) } catch (error) { unread.push(id) } } }',
    "async function f() { for (const id of ids) names.push(await readOr(null, () => repos.chats.findById(id), 'a label beside a row')) }",
    "async function f() { for (const ownerId of ids) await readForTier(unread, { tier: 'group', ownerId }, () => repos.groups.findByIdRaw(ownerId)) }",
    'const chat = await repos.chats.findById(chatId)',
    'const rows = await repos.characters.findByIds(ids.map((id) => id))',
  ],
})
