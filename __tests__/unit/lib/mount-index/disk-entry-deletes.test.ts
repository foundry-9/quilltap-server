/**
 * An index entry goes for the disk's sake through one door, `dropDiskEntry`
 * (`lib/mount-index/disk-entry.ts`), which keeps it when an upload has taken it
 * over meanwhile. A bare `deleteWithGC` there takes the upload's only bytes along,
 * and that was written at one place after another (refactor 5.1, S9.P2).
 *
 * The other callers are listed, each with the reason why the disk has no say in
 * its delete. `delete` of the links repository is the same call by another name.
 */

import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const LINKS = /(?:^|\.)docMountFileLinks$/

/** Every use of `deleteWithGC`, called or handed on, and every `delete` on the links repository. */
function entryDeletes(file: FenceFile): Hit[] {
  const hits: Hit[] = []
  const aliases = new Set<string>()
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && LINKS.test(node.initializer.getText())) {
      aliases.add(node.name.text)
    }
    if (ts.isBindingElement(node) && node.propertyName?.getText() === 'docMountFileLinks') aliases.add(node.name.getText())
    const isDelete = ts.isPropertyAccessExpression(node)
      && node.name.text === 'delete'
      && (LINKS.test(node.expression.getText()) || aliases.has(node.expression.getText()))
    if (isDelete || (ts.isIdentifier(node) && node.text === 'deleteWithGC')) {
      hits.push({ ...hitAt(file, node.getStart(), node.getWidth()), within: enclosingFunction(file, node.getStart()) })
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return hits
}

defineFence({
  name: 'an index entry that goes for the disk\'s sake',
  door: '`dropDiskEntry` (`lib/mount-index/disk-entry.ts`), and go on as beside an upload when it answers false',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories/'],
  sees: ['lib/mount-index/scanner.ts', 'lib/mount-index/folder-store-index.ts', 'lib/mount-index/conversion.ts', 'lib/doc-edit/reindex-file.ts'],
  find: entryDeletes,
  allowed: {
    'lib/mount-index/disk-entry.ts#dropDiskEntry': { matches: 1, reason: 'the door itself, which passes `forGoneFile`' },
    'lib/mount-index/folder-store-index.ts#removeUpload': { matches: 2, reason: 'it is the upload that somebody deletes or has moved, by its id' },
    'lib/mount-index/database-store.ts#deleteDatabaseDocument': { matches: 1, reason: 'a delete that was asked for, in a store that has no disk' },
    'lib/mount-index/database-store.ts#copyDatabaseFile': { matches: 1, reason: 'takes back the copy it has just made when it cannot be made a hard link, in a store that has no disk' },
    'lib/mount-index/sync/apply-store.ts': { matches: 1, reason: 'a sync writes to database stores only, and `onlyIf` keeps a file changed since it looked' },
    'lib/file-storage/wardrobe-image-bridge.ts#deleteWardrobeItemImageLink': { matches: 1, reason: 'a picture that a person takes off an item' },
    'lib/characters/archive-service.ts': { matches: 1, reason: 'files of a vault that the archive now holds' },
  },
  catches: [
    'async function sweep() { await getRepositories().docMountFileLinks.deleteWithGC(entry.id) }',
    'async function sweep() { const { docMountFileLinks } = getRepositories(); await docMountFileLinks.deleteWithGC(entry.id, undefined, {}) }',
    'async function sweep() { await repos.docMountFileLinks.delete(entry.id) }',
    'async function sweep() { const links = getRepositories().docMountFileLinks; await links.delete(entry.id) }',
    'async function sweep() { const { docMountFileLinks: links } = getRepositories(); await links.delete(entry.id) }',
    'const drop = links.deleteWithGC.bind(links)',
  ],
  passes: [
    "async function sweep() { if (!(await dropDiskEntry(entry, 'its file has gone'))) return }",
    'async function prune() { await repos.docMountFolders.delete(row.id); links.delete(key) }',
    "const LINK_DELETE = 'docMountFileLinks.deleteWithGC'",
  ],
})
