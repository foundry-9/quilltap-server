/**
 * A file deleted for the operator is closed wherever it is open (#1151), and one
 * that moves takes its open documents along (#1152). The delete door
 * (`lib/files/delete-stored-file.ts`) may not import `lib/services`, so whoever
 * calls it for a route hands it `closingOpenDocuments` as `watchRemoval`.
 *
 * Each delete has a closing of its own and each move a sweep of its own (refactor
 * 5.1, S17.P2): a file with two closings and two deletes may still have a delete
 * that closes nothing. The pairs are read from the syntax tree, one function at a
 * time. What a closing or a sweep is told to look for is not compared with what
 * the call deletes or moves.
 */

import ts from 'typescript';

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../helpers/fence';

// ─── What counts ─────────────────────────────────────────────────────────────

/** Functions that delete stored files and take a `watchRemoval`. A sync takes one for the deletes it carries. */
const TAKES_WATCH: ReadonlySet<string> = new Set([
  'deleteStoredFile', 'deleteStoredFiles', 'deleteStoreFileAtPath', 'deleteFolder',
  'removeFromUserGallery', 'removeFromCharacterGallery', 'deleteAvatarRoll', 'syncMountPoint',
]);

/** Those, what deletes one file in a store beneath them, and the index's own delete. */
const DELETES: ReadonlySet<string> = new Set([
  ...TAKES_WATCH, 'deleteDatabaseDocument', 'deleteDatabaseDocumentIfExists', 'deleteDocument', 'deleteDocumentResponse',
  'deleteFile', 'deleteWithGC', 'dropDiskEntry',
]);

/** Functions that move a file or a folder in a store. */
const MOVES: ReadonlySet<string> = new Set([
  'moveDatabaseFile', 'moveDatabaseDocument', 'moveDatabaseFolder', 'renameDocument', 'renameDocumentResponse',
]);

/** What has the open documents follow a move. */
const SWEEPS: ReadonlySet<string> = new Set([
  'sweepChatDocumentsAfterMove', 'sweepChatDocumentsAfterFolderMove', 'followMovedFiles', 'followMovedFolder',
]);

/** Asked before a delete; each answers what closes the documents once the file has gone. */
const ASKED_BEFORE: ReadonlySet<string> = new Set(['beforeDocumentDelete', 'watchRemoval']);

// ─── The syntax tree ─────────────────────────────────────────────────────────

const holds = (outer: ts.Node, inner: ts.Node): boolean => outer.getStart() <= inner.getStart() && inner.end <= outer.end;

function descendants(root: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => { found.push(node); ts.forEachChild(node, visit); };
  ts.forEachChild(root, visit);
  return found;
}

/** The function a node runs in. A callback is one of its own: it may run later, many times, or never. */
function ownerOf(node: ts.Node): ts.Node {
  let at = node.parent;
  while (at.parent && !ts.isFunctionLike(at)) at = at.parent;
  return at;
}

/** The nodes above `from`, up to but without the first that also holds `other`. */
function wayUpTo(from: ts.Node, other: ts.Node): ts.Node[] {
  const way: ts.Node[] = [from];
  for (let at = from.parent; at && !holds(at, other); at = at.parent) way.push(at);
  return way;
}

const isLoop = (node: ts.Node): boolean => ts.isIterationStatement(node, false);

/** Does `node` run only sometimes when the statement it is part of runs? The arm of a branch, or a `catch`. */
function isOptional(node: ts.Node): boolean {
  const { parent } = node;
  if (ts.isIfStatement(parent)) return node !== parent.expression;
  if (ts.isConditionalExpression(parent)) return node !== parent.condition;
  if (ts.isBinaryExpression(parent)) {
    return node === parent.right
      && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(parent.operatorToken.kind);
  }
  return ts.isCaseOrDefaultClause(node) || ts.isCatchClause(node);
}

/** Does this block end by leaving, so that what stands after it does not run? */
function leaves(node: ts.Node): boolean {
  const last = ts.isBlock(node) || ts.isCaseOrDefaultClause(node) ? node.statements[node.statements.length - 1] : undefined;
  return last !== undefined
    && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isContinueStatement(last) || ts.isBreakStatement(last));
}

/** Does `also` run once for each time `call` does, as far as the branches and loops around the two say? */
const runsWith = (also: ts.Node, call: ts.Node): boolean =>
  ownerOf(also) === ownerOf(call)
  && !wayUpTo(also, call).some((node) => isLoop(node) || isOptional(node))
  && !wayUpTo(call, also).some(isLoop);

interface Use {
  /** The call, or the place where the function is handed on without one. */
  node: ts.Node;
  name: string;
}

/** Is this name written as a value, and not declared, imported, exported, a key or part of a type? */
function isValue(id: ts.Identifier): boolean {
  const { parent } = id;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isTypeQueryNode(parent) || ts.isQualifiedName(parent)) return false;
  if (ts.isBindingElement(parent)) return parent.initializer === id;
  return !('name' in parent && parent.name === id);
}

/** Is this a module: imported whole, or awaited (`const core = await documentCore()`)? */
function moduleTest(nodes: readonly ts.Node[]): (on: ts.Expression) => boolean {
  const named = new Set(nodes.flatMap((node) => {
    if (ts.isNamespaceImport(node)) return [node.name.text];
    return ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isAwaitExpression(node.initializer) ? [node.name.text] : [];
  }));
  return (on) => (ts.isIdentifier(on) ? named.has(on.text) : ts.isParenthesizedExpression(on) && ts.isAwaitExpression(on.expression));
}

/**
 * Every use of the functions named, under whatever name the file gives them:
 * called, called on the module they are in, or handed on as a value. A name that
 * the file gives to a function of its own, and does not export, is another
 * function. So is a method of that name on any other object, except the index's
 * `deleteWithGC`, which is always one.
 */
function usesOf(file: FenceFile, names: ReadonlySet<string>): Use[] {
  if (![...names].some((name) => file.code.includes(name))) return [];
  const nodes = descendants(file.ast());
  const known = new Map([...names].map((name) => [name, name]));
  for (const node of nodes) {
    if ((ts.isImportSpecifier(node) || ts.isBindingElement(node)) && node.propertyName && ts.isIdentifier(node.name)) {
      const from = node.propertyName.getText();
      if (names.has(from)) known.set(node.name.text, from);
    }
    if (ts.isFunctionDeclaration(node) && node.name && names.has(node.name.text)
      && !node.modifiers?.some((one) => one.kind === ts.SyntaxKind.ExportKeyword)) known.delete(node.name.text);
  }
  const isModule = moduleTest(nodes);
  const uses: Use[] = [];
  for (const node of nodes) {
    if (!ts.isIdentifier(node)) continue;
    const { parent } = node;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
      const call = ts.isCallExpression(parent.parent) && parent.parent.expression === parent ? parent.parent : undefined;
      if (names.has(node.text) && (node.text === 'deleteWithGC' || (call && isModule(parent.expression)))) uses.push({ node: call ?? parent, name: node.text });
      continue;
    }
    const name = known.get(node.text);
    if (name === undefined) continue;
    if (ts.isCallExpression(parent) && parent.expression === node) uses.push({ node: parent, name });
    else if (isValue(node)) uses.push({ node, name });
  }
  return uses;
}

const callsOf = (file: FenceFile, names: ReadonlySet<string>): ts.CallExpression[] =>
  usesOf(file, names).map(({ node }) => node).filter(ts.isCallExpression);

/** The uses that no partner is left for, as hits. A partner serves one use; the nearest is asked first. */
function unpaired(file: FenceFile, uses: readonly Use[], partners: readonly ts.CallExpression[], serves: (partner: ts.CallExpression, use: Use) => boolean): Hit[] {
  const taken = new Set<ts.CallExpression>();
  const distance = (partner: ts.Node, use: Use): number => Math.abs(partner.getStart() - use.node.getStart());
  return uses.filter((use) => {
    const partner = partners.filter((one) => !taken.has(one) && serves(one, use)).sort((a, b) => distance(a, use) - distance(b, use))[0];
    if (partner) taken.add(partner);
    return !partner;
  }).map(({ node }) => ({ ...hitAt(file, node.getStart(), node.getWidth()), within: enclosingFunction(file, node.getStart()) }));
}

// ─── Deletes ─────────────────────────────────────────────────────────────────

/** Is `watchRemoval` in an object among the call's own arguments? `undefined` in its place closes nothing. */
function carriesWatch({ node, name }: Use): boolean {
  return TAKES_WATCH.has(name) && ts.isCallExpression(node) && node.arguments.some((argument) =>
    ts.isObjectLiteralExpression(argument) && argument.properties.some((part) =>
      part.name?.getText() === 'watchRemoval'
      && !(ts.isPropertyAssignment(part) && ['undefined', 'null'].includes(part.initializer.getText()))));
}

/** Is the delete what this `deleteClosingDocuments` was given to run, once? */
function runsInside(wrapper: ts.CallExpression, { node }: Use): boolean {
  const callback = ownerOf(node);
  return wrapper.arguments.some((argument) => argument === callback)
    && !wayUpTo(node, wrapper).slice(0, wayUpTo(node, wrapper).indexOf(callback)).some(isLoop);
}

/** Was this asked before the delete, and is what it answered called afterwards? */
function closesAfter(asked: ts.CallExpression, { node }: Use): boolean {
  if (asked.end > node.getStart() || !runsWith(asked, node)) return false;
  let at: ts.Node = asked;
  while (at.parent && !ts.isVariableDeclaration(at) && !ts.isStatement(at)) at = at.parent;
  if (!ts.isVariableDeclaration(at)) return false;
  const answered = new Set((ts.isIdentifier(at.name) ? [at.name] : descendants(at.name).filter(ts.isIdentifier)).map((id) => id.text));
  return descendants(ownerOf(node)).some((after) =>
    ts.isCallExpression(after) && after.getStart() >= node.end && ts.isIdentifier(after.expression) && answered.has(after.expression.text));
}

function deletesThatCloseNothing(file: FenceFile): Hit[] {
  const deletes = usesOf(file, DELETES).filter((use) => !carriesWatch(use));
  if (deletes.length === 0) return [];
  const wrappers = new Set(callsOf(file, new Set(['deleteClosingDocuments'])));
  return unpaired(file, deletes, [...wrappers, ...callsOf(file, ASKED_BEFORE)],
    (partner, use) => (wrappers.has(partner) ? runsInside(partner, use) : closesAfter(partner, use)));
}

defineFence({
  name: 'a delete that leaves its document open',
  door: '`watchRemoval: closingOpenDocuments()` in the delete\'s own arguments, `deleteClosingDocuments` around it, or `beforeDocumentDelete` before it and its `closeDocuments` after',
  roots: ['lib', 'server'],
  exclude: ['lib/database/repositories'],
  sees: ['lib/characters/vault/items.ts', 'lib/mount-index/sync/apply-store.ts', 'server/routes/v1/files/[id]/actions/delete.ts'],
  find: deletesThatCloseNothing,
  allowed: {
    // The doors themselves; each caller of them is looked at here.
    'lib/files/delete-stored-file.ts#deleteStoreFileAtPath': { matches: 1, reason: 'hands on the options it was given, `watchRemoval` with them' },
    'lib/documents/core/delete.ts#deleteDocument': { matches: 3, reason: 'the document core\'s own delete; its callers close' },
    'lib/documents/operator-doc-http.ts#deleteDocumentResponse': { matches: 1, reason: 'answers the two Document Mode delete routes, which ask around it' },
    'lib/mount-index/database-store.ts#deleteDatabaseDocument': { matches: 1, reason: 'the store\'s own delete; its callers close' },
    'lib/mount-index/database-store.ts#deleteDatabaseDocumentIfExists': { matches: 1, reason: 'the store\'s own delete; its callers close' },
    'lib/mount-index/database-store.ts#copyDatabaseFile': { matches: 1, reason: 'takes back the copy it has just made when it cannot be made a hard link' },
    'lib/mount-index/file-ops.ts#deleteAtDest': { matches: 1, reason: 'the store\'s own delete; the callers of `deleteFile` close' },
    'lib/mount-index/file-ops.ts#deleteAtSource': { matches: 1, reason: 'the source of a move, whose documents follow it' },
    // The index follows what has happened to the file.
    'lib/mount-index/disk-entry.ts#dropDiskEntry': { matches: 1, reason: 'the door for an entry that goes for the disk\'s sake; each caller of it is looked at here' },
    'lib/mount-index/folder-store-index.ts#undoArrival': { matches: 1, reason: 'the entry of a path that no file was put at' },
    'lib/mount-index/folder-store-index.ts#removeUpload': { matches: 2, reason: 'the index half of a delete or a move; whoever asked for it closes' },
    'lib/mount-index/folder-store-index.ts#settleWrittenPlace': { matches: 1, reason: 'a second entry of a file that is still there' },
    'lib/mount-index/folder-store-index.ts#moveFileLink': { matches: 1, reason: 'a second entry of the file that has just moved there' },
    'lib/mount-index/scanner.ts#recordIndexedFile': { matches: 1, reason: 'takes back the entry it has just made when the chunks fail' },
    'lib/mount-index/scanner.ts#keepUnindexedFileClosed': { matches: 1, reason: 'the entry of a file that is still on disk' },
    'lib/mount-index/scanner.ts#removeMountFile': { matches: 1, reason: 'the index follows what another program did on disk' },
    'lib/mount-index/conversion.ts#convertMountPointToDatabase': { matches: 1, reason: 'the entry of a file that had gone from disk when its store was converted' },
    // Files that nobody keeps open, or that go with what they belong to.
    'lib/cascade-delete.ts#deleteFileCompletely': { matches: 1, reason: 'the chats and characters that used the pictures are being deleted with them' },
    'lib/background-jobs/maintenance/collapse-stale-chat-assets.ts#deleteCandidate': { matches: 1, reason: 'generated pictures of a chat nobody has used for a while' },
    'lib/characters/archive-service.ts#pruneVault': { matches: 1, reason: 'generated pictures of a character that is being archived' },
    'lib/console-engine/attachments.ts#discardConsoleAttachment': { matches: 1, reason: 'a file attached to a Console message that is discarded with it' },
    'lib/file-storage/commonplace-digest-vault-bridge.ts#mirrorFiles': { matches: 1, reason: 'Quilltap\'s own mirror of a memory digest that is empty now' },
    'lib/file-storage/conversation-summary-vault-bridge.ts#removeSummaryFile': { matches: 1, reason: 'Quilltap\'s own summary of a conversation, replaced or withdrawn with it' },
    'lib/file-storage/wardrobe-image-bridge.ts#deleteWardrobeItemImageLink': { matches: 1, reason: 'a picture of an item, dropped on the item\'s own page' },
    'lib/mount-index/folder-ops.ts#copyFolder': { matches: 1, reason: 'copies that a folder copy made and takes back when it fails' },
    'lib/startup/migrate-vault-physical-files.ts#migrateVaultPhysicalFiles': { matches: 1, reason: 'files of an older version, removed at start-up' },
    'lib/themes/drafts/store.ts#deleteDraftFile': { matches: 1, reason: 'a theme draft is edited in the Atelier, not in Document Mode' },
    'lib/themes/drafts/store.ts#deleteDraftFolder': { matches: 1, reason: 'a theme draft is edited in the Atelier, not in Document Mode' },
    'lib/tools/handlers/doc-edit/file-management-handlers.ts#handleDeleteFolder': { matches: 1, reason: 'doc_delete_folder deletes empty folders only' },
    'lib/wardrobe/vault-sync.ts#projectVaultWardrobe': { matches: 1, reason: 'a wardrobe file of an older version, once its items have files of their own' },
  },
  catches: [
    // One delete closed twice beside one closed by none (L302), in the bare form and through `watchRemoval`.
    `async function f() { const { closeDocuments } = await beforeDocumentDelete(a, o); await deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at)); await closeDocuments(); await deleteDatabaseDocument(id, other) }`,
    `async function f() { const after = await watchRemoval?.(a); await deleteStoredFile(a, { watchRemoval }); await after?.(); await deleteStoreFileAtPath(store, at) }`,
    // The word in a comment, and the name only imported.
    `async function f() { /* watchRemoval, closes the documents */ await deleteStoredFile(file) }`,
    `import { deleteClosingDocuments } from '@/lib/documents/core'\nexport const f = () => deleteDatabaseDocument(id, at)`,
    // A second delete (#1155), and one beside a sync.
    `async function f() { await deleteStoredFile(a, { watchRemoval }); await deleteStoreFileAtPath(store, at) }`,
    `async function f() { await syncMountPoint(store, body, { watchRemoval }); await deleteStoreFileAtPath(store, at) }`,
    `async function f() { await deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at)); await deleteDatabaseDocument(id, other) }`,
    `async function f() { await deleteClosingDocuments(a, async () => { await deleteDocument(b); return deleteDocument(a) }) }`,
    // One closing for many deletes, or for a delete elsewhere.
    `async function f() { await deleteClosingDocuments(a, async () => { for (const b of all) await deleteDocument(b); return true }) }`,
    `async function f() { const { closeDocuments } = await beforeDocumentDelete(a, o); for (const b of all) await deleteDocument(b); await closeDocuments() }`,
    `async function f() { const { closeDocuments } = await beforeDocumentDelete(a, o); await closeDocuments() }\nasync function g() { await deleteDocument(b) }`,
    `async function f() { if (x) { const { closeDocuments } = await beforeDocumentDelete(a, o); await closeDocuments() } else { await deleteDocument(a) } }`,
    // Asked, and what it answered never called.
    `async function f() { const { hiddenFromCharacters } = await beforeDocumentDelete(a, o); await deleteDocument(a); return hiddenFromCharacters }`,
    // Nothing handed on, or handed to a function that does not take it.
    `async function f() { await deleteStoredFile(a, { watchRemoval: undefined }) }`,
    `async function f() { await deleteDocument(a, { watchRemoval }) }`,
    `async function f() { await syncMountPoint(store, body) }`,
    `async function f(repos) { await repos.docMountFileLinks.deleteWithGC(id) }`,
    // Loaded when needed, under another name, on the module, or not called here.
    `async function f() { const { deleteDatabaseDocument: drop } = await import('@/lib/mount-index/database-store'); await drop(id, at) }`,
    `import { deleteDocument as drop } from '@/lib/documents/core'\nexport const f = () => drop(at)`,
    `async function f() { const core = await documentCore(); await core.deleteDocument(at) }`,
    `const f = (ids) => Promise.all(ids.map(deleteStoredFile))`,
    `import { deleteStoredFile } from '@/lib/files/delete-stored-file'\nexport const door = { remove: deleteStoredFile }`,
  ],
  passes: [
    `async function f() { await deleteStoredFile(a, { watchRemoval: closingOpenDocuments() }) }`,
    `async function f() { await deleteStoredFile(a, { watchRemoval }); await deleteFolder({ ...at, watchRemoval: closing }) }`,
    `async function f() { await deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at)); await deleteClosingDocuments(b, async () => (await deleteDocument(b)) === 'deleted') }`,
    `async function f() { const { hiddenFromCharacters, closeDocuments } = await beforeDocumentDelete(a, o); if ((await deleteDocument(a)) !== 'deleted') return null; await closeDocuments() }`,
    `async function f() { for (const a of all) { const after = await watchRemoval?.(a); await deleteFile(a); await after?.() } }`,
    `async function deleteFile(path) { await fs.unlink(path) }\nexport const f = () => deleteFile(tmp)`,
    `const f = (location, body) => (body.deleteFile ? location.deleteFolder(folder) : null)`,
    `import { deleteStoredFile } from '@/lib/files/delete-stored-file'\nlet outcome: Awaited<ReturnType<typeof deleteStoredFile>>`,
  ],
});

// ─── Moves ───────────────────────────────────────────────────────────────────

/** Functions of the file's own that sweep and do not move: a call of one is a sweep. */
function ownSweeps(file: FenceFile): Set<string> {
  const sweeps = callsOf(file, SWEEPS);
  const moves = usesOf(file, MOVES);
  return new Set(file.ast().statements.filter(ts.isFunctionDeclaration)
    .filter((own) => own.name && sweeps.some((sweep) => holds(own, sweep)) && !moves.some(({ node }) => holds(own, node)))
    .map((own) => own.name!.text));
}

function movesThatNothingFollows(file: FenceFile): Hit[] {
  const moves = usesOf(file, MOVES);
  if (moves.length === 0) return [];
  const own = ownSweeps(file);
  const ownCalls = descendants(file.ast()).filter(ts.isCallExpression)
    .filter((call) => ts.isIdentifier(call.expression) && own.has(call.expression.text));
  return unpaired(file, moves, [...callsOf(file, SWEEPS), ...ownCalls], (sweep, { node }) =>
    sweep.getStart() >= node.end && runsWith(sweep, node) && !wayUpTo(node, sweep).some(leaves));
}

defineFence({
  name: 'a move that leaves its open documents behind',
  door: '`sweepChatDocumentsAfterMove`, `sweepChatDocumentsAfterFolderMove`, `followMovedFiles` or `followMovedFolder` after the move, in the same function',
  roots: ['lib', 'server'],
  sees: ['lib/scenarios/location.ts', 'lib/mount-index/item-folder-ops.ts', 'lib/mount-index/vault-projection.ts', 'lib/characters/vault/items.ts'],
  find: movesThatNothingFollows,
  allowed: {
    'lib/mount-index/database-store.ts#moveDatabaseDocument': { matches: 1, reason: 'the store\'s own move; its callers sweep' },
    'lib/mount-index/file-ops.ts#moveFileUnpublished': { matches: 1, reason: 'the first half of `moveFile`, which sweeps after it' },
    'lib/documents/core/move.ts#renameDocument': { matches: 1, reason: 'the document core\'s own rename; its callers sweep' },
    'lib/documents/operator-doc-http.ts#renameDocumentResponse': { matches: 1, reason: 'answers the two Document Mode rename routes, which sweep after it' },
  },
  catches: [
    // One move swept twice beside one swept by none (L302).
    `async function f() { await moveDatabaseDocument(id, a, b); await followMovedFiles(id, [a]); await sweepChatDocumentsAfterMove(at); await moveDatabaseFolder(id, c, d) }`,
    `import { sweepChatDocumentsAfterMove } from '@/lib/documents/core'\nexport const f = () => moveDatabaseDocument(id, a, b)`,
    `async function f() { await moveDatabaseDocument(id, a, b); await moveDatabaseFolder(id, c, d); await sweepChatDocumentsAfterMove(at) }`,
    `async function f() { await sweepChatDocumentsAfterMove(at); await moveDatabaseDocument(id, a, b) }`,
    // The sweep does not run after this move, or not for each.
    `async function f() { if (db) { await moveDatabaseFolder(id, a, b); return } await sweepChatDocumentsAfterFolderMove(at) }`,
    `async function f() { if (db) { await moveDatabaseFolder(id, a, b) } else { await sweepChatDocumentsAfterFolderMove(at) } }`,
    `async function f() { for (const a of all) await renameDocument(a, b); await sweepChatDocumentsAfterMove(at) }`,
    `async function f() { await renameDocument(a, b) }\nasync function g() { await sweepChatDocumentsAfterMove(at) }`,
  ],
  passes: [
    `async function f() { await moveDatabaseFolder(id, a, b); await sweepChatDocumentsAfterFolderMove(at) }`,
    `async function f() { try { await moveDatabaseFolder(id, a, b) } catch (e) { throw known(e) } await followMovedFolder(id, a, b) }`,
    `async function f() { const moved = await renameDocument(a, b); if (!moved.ok) throw new Error('taken'); await sweepChatDocumentsAfterMove(at) }`,
    `async function f() { await moveDatabaseFolder(id, a, b); await sweepOwn(a, b) }\nasync function sweepOwn(a, b) { await sweepChatDocumentsAfterFolderMove({ a, b }) }`,
  ],
});
