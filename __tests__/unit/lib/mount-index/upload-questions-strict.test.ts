/**
 * "Is an upload kept in the database at this path?" decides what a write, a move or
 * a delete in a folder-backed store does to the only copy of a file. A read that
 * failed is not the answer "no" (refactor 5.1, S9.P2).
 *
 * An ordinary repository read answers a failure with nothing found. So wherever the
 * code asks about uploads, it reads the store's row and the index entries inside
 * `withStrictRepositoryFailures`. That is: in `indexed-place.ts`, which holds the
 * questions, and in every file that imports it, the door for deletes
 * (`disk-entry.ts`) or the repository's refusal (`held-upload-error.ts`). The rule
 * was broken at one place after another, each time by a read beside a strict one.
 */

import ts from 'typescript'

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const ASKS_ABOUT_UPLOADS = /(?:^|\/)(?:indexed-place|disk-entry|held-upload-error)$/
const READS: Readonly<Record<string, RegExp>> = {
  docMountPoints: /^findById$/,
  docMountFileLinks: /^(?:findById|findByIdWithContent|findByMountPointAndPath|findByMountPointId)$/,
}

function asksAboutUploads(file: FenceFile): boolean {
  if (ASKS_ABOUT_UPLOADS.test(file.rel.replace(/\.ts$/, ''))) return true
  return file.ast().statements.some((statement) => ts.isImportDeclaration(statement)
    && ts.isStringLiteral(statement.moduleSpecifier) && ASKS_ABOUT_UPLOADS.test(statement.moduleSpecifier.text))
}

/** The repository an expression is: `repos.docMountPoints`, or a name it was given. */
function repositoryNames(file: FenceFile): Map<string, string> {
  const names = new Map(Object.keys(READS).map((name) => [name, name]))
  const visit = (node: ts.Node): void => {
    if (ts.isBindingElement(node) && node.propertyName && Object.hasOwn(READS, node.propertyName.getText())) {
      names.set(node.name.getText(), node.propertyName.getText())
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
      && ts.isPropertyAccessExpression(node.initializer) && Object.hasOwn(READS, node.initializer.name.text)) {
      names.set(node.name.text, node.initializer.name.text)
    }
    ts.forEachChild(node, visit)
  }
  visit(file.ast())
  return names
}

function looseReads(file: FenceFile): Hit[] {
  if (!asksAboutUploads(file)) return []
  const names = repositoryNames(file)
  const hits: Hit[] = []
  const visit = (node: ts.Node, strict: boolean): void => {
    if (ts.isPropertyAccessExpression(node) && !strict) {
      const receiver = ts.isPropertyAccessExpression(node.expression) ? node.expression.name.text : node.expression.getText()
      const repository = names.get(receiver)
      if (repository && READS[repository].test(node.name.text)) {
        hits.push({ ...hitAt(file, node.name.getStart(), node.name.getWidth()), text: `${repository}.${node.name.text}`, within: enclosingFunction(file, node.getStart()) })
      }
    }
    const inside = strict || (ts.isCallExpression(node) && node.expression.getText() === 'withStrictRepositoryFailures')
    ts.forEachChild(node, (child) => visit(child, inside))
  }
  visit(file.ast(), false)
  return hits
}

const IMPORT = "import { findUploadBesideFile } from '@/lib/mount-index/indexed-place'\n"

defineFence({
  name: 'a read that decides about an upload kept in the database',
  door: '`withStrictRepositoryFailures(() => …)` around the read, so that a failure ends the operation',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories/'],
  sees: [
    'lib/mount-index/indexed-place.ts', 'lib/mount-index/file-ops.ts', 'lib/mount-index/scanner.ts', 'lib/documents/core/write.ts',
    'server/routes/v1/mount-points/[id]/files/[...path]/route.ts',
  ],
  find: looseReads,
  allowed: {
    'lib/doc-edit/path-resolver.ts#resolveDocumentStorePath': { matches: 1, reason: '`readEach` over the stores a name may mean: one that cannot be read is named in the refusal, and nothing is done' },
    'lib/doc-edit/path-resolver.ts#resolveGeneralPath': { matches: 1, reason: 'a store that cannot be read is refused as not found, and nothing is done' },
    'lib/doc-edit/path-resolver.ts#getAccessibleMountPoints': { matches: 1, reason: 'a list of the stores a character can name; nothing is written by it' },
    'lib/tools/handlers/doc-edit/shared.ts#resolveGeneralStoreMount': { matches: 1, reason: 'which store a listing shows; nothing is written by it' },
    'lib/tools/handlers/doc-edit/shared.ts#characterReadRuleFor': { matches: 2, reason: 'what a listing or a search shows; nothing is written by it' },
    'lib/tools/handlers/doc-edit/shared.ts#assertWriteDoesNotTargetPeerVault': { matches: 1, reason: 'only the words of a refusal; the path is resolved, and refused, elsewhere' },
    'lib/tools/handlers/doc-edit/text-handlers.ts#heldUploadsFor': { matches: 1, reason: 'the uploads a listing or a search shows; nothing is written by it' },
    'lib/tools/handlers/doc-edit/blob-handlers.ts#blobsOpenToCaller': { matches: 1, reason: 'the blobs a listing shows; nothing is written by it' },
    'lib/tools/handlers/doc-edit/photo-handlers.ts#findExistingPhotosLinkBySha': { matches: 1, reason: 'whether an album has a picture already; a miss saves a second copy' },
    'lib/tools/handlers/doc-edit/photo-handlers.ts#listImages': { matches: 2, reason: 'the pictures a listing shows; nothing is written by it' },
    'lib/tools/handlers/doc-edit/photo-handlers.ts#showImage': { matches: 1, reason: 'the picture a tool shows; nothing is written by it' },
    'lib/console-engine/attachments.ts#consoleAttachmentUri': { matches: 1, reason: 'only the name of the store in an address' },
    'lib/photos/album-places.ts#isInAlbum': { matches: 1, reason: 'a label on a picture; the one caller that deletes by it is itself inside the strict scope' },
    'lib/photos/album-places.ts#searchAlbums': { matches: 1, reason: 'where a search looks; nothing is written by it' },
    'lib/themes/drafts/location.ts#themeDraftPlaces': { matches: 1, reason: 'which folders hold theme drafts, not what is at a path' },
    'lib/mount-index/conversion.ts#writeStoreToDirectory': { matches: 1, reason: 'only names the files that a count which throws has found missing' },
    'lib/mount-index/file-ops.ts#entryOfFile': { matches: 1, reason: 'the hard link is made by then; with no entry no group is bound, which is logged' },
    'lib/mount-index/file-ops.ts#sweepOpenDocumentsAfterMove': { matches: 1, reason: 'only the name of the store, after the move' },
    'server/routes/v1/mount-points/[id]/files/[...path]/route.ts#handleLinks': { matches: 1, reason: 'only the name of a store in a list of places; the read goes on through `readOr`' },
    'lib/mount-index/store-file.ts#storeMountFile': { matches: 2, reason: 'the file is stored by then; without its entry the answer has no link id' },
  },
  catches: [
    `${IMPORT}async function edit() { const store = await getRepositories().docMountPoints.findById(id); return store && findUploadBesideFile(store, at) }`,
    `${IMPORT}async function drop() { const { docMountFileLinks } = getRepositories(); return docMountFileLinks.findByMountPointAndPath(id, at) }`,
    `${IMPORT}async function drop() { const { docMountFileLinks: links } = getRepositories(); return links.findByMountPointId(id) }`,
    `${IMPORT}async function drop() { const links = repos.docMountFileLinks; return links.findByIdWithContent(id) }`,
    "import { dropDiskEntry } from './disk-entry'\nasync function drop() { await dropDiskEntry(await repos.docMountFileLinks.findByMountPointAndPath(id, at), 'gone') }",
  ],
  passes: [
    `${IMPORT}async function edit() { return withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(id)) }`,
    `${IMPORT}async function edit() { return withStrictRepositoryFailures(async () => { const { docMountFileLinks } = getRepositories(); return docMountFileLinks.findByMountPointAndPath(id, at) }) }`,
    'async function show() { return getRepositories().docMountPoints.findById(id) }',
  ],
})
