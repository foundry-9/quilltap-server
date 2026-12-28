/**
 * A file deleted for the operator is closed wherever it is open (#1151). The
 * delete door (`lib/files/delete-stored-file.ts`) may not import `lib/services`,
 * so whoever calls it for a route hands it `closingOpenDocuments`. This holds
 * every caller to that, and every caller of a move to the counterpart: the open
 * documents follow the file (#1152).
 */

import { readSourceFiles, stripComments } from '../../helpers/source-tree';

/** Callers that delete with no `watchRemoval`, and why. */
const EXEMPT: Record<string, string> = {
  'lib/cascade-delete.ts': 'the chats and characters that used the pictures are being deleted with them',
  'lib/themes/drafts/store.ts': 'a theme draft is edited in the Atelier, not in Document Mode',
  'lib/tools/handlers/doc-edit/file-management-handlers.ts': 'doc_delete_folder deletes empty folders only',
};

/** An import of a function that deletes stored files. A type alone is not one. */
const IMPORTS_DELETE = [
  /import (?!type)[^;]*\b(?:deleteStoredFiles?|deleteStoreFileAtPath)\b[^;]*from '(?:@\/lib\/files|\.)\/delete-stored-file'/,
  /import\('@\/lib\/files\/delete-stored-file'\)/,
  /import (?!type)[^;]*\bdeleteFolder\b[^;]*from '(?:@\/lib\/mount-index|\.)\/folder-ops'/,
  /import (?!type)[^;]*\bremoveFrom(?:User|Character)Gallery\b[^;]*from '@\/lib\/photos\/[\w-]+'/,
  /import (?!type)[^;]*\bdeleteAvatarRoll\b[^;]*from '@\/lib\/photos\/[\w-]+'/,
];

/** A static import of what deletes one file in a store beneath that door, or a dynamic one of `deleteFile`. */
const IMPORTS_LOWER_DELETE = [
  /import (?!type)[^;]*?\b(?:deleteDatabaseDocument(?:IfExists)?|deleteDocument)\b[^;]*?from '[^']*\/(?:database-store|core)'/,
  /import (?!type)[^;]*?\bdeleteFile\b[^;]*?from '[^']*\/file-ops'/,
  /\bdeleteFile\b[^;]*import\('@\/lib\/mount-index\/file-ops'\)/,
];

/** The modules those are in, loaded when they are needed, by name or by a loader of the file's own (`documentCore()`). */
const LOADS_THE_CORE = /import\('[^']*\/(?:documents\/core|mount-index\/database-store)'\)/;

/** A call of one of them (not of a function of the file's own that has the name). */
const LOWER_DELETE = /(?<!function |\.)\b(?:deleteDatabaseDocument(?:IfExists)?|deleteDocument|deleteFile)\(/g;

/** The code without its comments and imports: a name that is only imported closes nothing. */
const codeOf = (text: string): string => stripComments(text).replace(/^import [^;]*?from '[^']*';?$/gm, '');

const deletesBeneath = (text: string): boolean => IMPORTS_LOWER_DELETE.some((one) => one.test(text))
  || (LOADS_THE_CORE.test(text) && (codeOf(text).match(LOWER_DELETE) ?? []).length > 0);

/** What a caller of those does, to close the documents open on the file: once for each delete. */
const CLOSES = /\b(?:beforeDocumentDelete|deleteClosingDocuments)\(|\bwatchRemoval(?:\?\.\(|\s*[:,}])/g;
const closesEach = (text: string, deletes: RegExp): boolean => {
  const code = codeOf(text);
  const closings = (code.match(CLOSES) ?? []).length;
  return closings > 0 && closings >= (code.match(deletes) ?? []).length;
};

/**
 * A call of a function that deletes stored files (not of a function of the file's
 * own that has the name). A sync is counted with them: it takes a `watchRemoval`
 * of its own, which would otherwise stand in for one that a delete has lost.
 */
const DOOR_DELETE = /(?<!function |\.)\b(?:deleteStoredFiles?|deleteStoreFileAtPath|deleteFolder|removeFrom(?:User|Character)Gallery|deleteAvatarRoll|syncMountPoint)\(/g;

/** A `watchRemoval` handed on or asked for: once for each delete. A name in a comment or an import closes nothing. */
const WATCHES = /\bwatchRemoval(?:\?\.\(|\s*[:,})])/g;
const watchesEach = (text: string): boolean => {
  const code = codeOf(text);
  const watches = (code.match(WATCHES) ?? []).length;
  return watches > 0 && watches >= (code.match(DOOR_DELETE) ?? []).length;
};

it('passes watchRemoval at every delete of a stored file', () => {
  const callers = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'] })
    .filter(({ text }) => IMPORTS_DELETE.some((one) => one.test(text)));
  expect(callers.length).toBeGreaterThan(10);
  expect(callers.filter(({ rel, text }) => !(rel in EXEMPT) && !watchesEach(text)).map(({ rel }) => rel)).toEqual([]);
  // An exemption that names no caller any more goes.
  expect(Object.keys(EXEMPT).filter((rel) => !callers.some((caller) => caller.rel === rel))).toEqual([]);
});

it.each([
  ['the word in a comment only', "import { deleteStoredFile } from '@/lib/files/delete-stored-file';\n// watchRemoval, closes the documents\nawait deleteStoredFile(file);", false],
  ['a second delete that hands nothing on (#1155)', "await deleteStoredFile(a, { watchRemoval });\nawait deleteStoreFileAtPath(store, at);", false],
  ['a delete that hands it on', "await deleteStoredFile(a, { watchRemoval: closingOpenDocuments() });", true],
  ['a delete that hands nothing on, beside a sync that does', "await syncMountPoint(store, body, { watchRemoval });\nawait deleteStoreFileAtPath(store, at);", false],
  ['a second delete between a glob in a string and a later comment', "await deleteStoredFile(a, { watchRemoval });\nconst TOOLS = 'Tools/*.tool.json';\nawait deleteStoreFileAtPath(store, at);\n/* a later comment */", false],
  ['two deletes that both do', "await deleteStoredFile(a, { watchRemoval });\nawait deleteFolder({ ...at, watchRemoval: closing });", true],
])('sees through %s', (_what, text, watches) => {
  expect(watchesEach(text)).toBe(watches);
});

/** Callers that close nothing, and why. */
const LOWER_EXEMPT: Record<string, string> = {
  'lib/background-jobs/maintenance/collapse-stale-chat-assets.ts': 'generated pictures of a chat nobody has used for a while',
  'lib/console-engine/attachments.ts': 'a file attached to a Console message that is discarded with it',
  'lib/documents/core/delete.ts': 'the document core\'s own delete; its callers close',
  'lib/documents/operator-doc-http.ts': 'answers the two Document Mode delete routes, which ask beforeDocumentDelete around it',
  'lib/file-storage/commonplace-digest-vault-bridge.ts': 'Quilltap\'s own mirror of a memory digest that is empty now',
  'lib/file-storage/conversation-summary-vault-bridge.ts': 'Quilltap\'s own summary of a conversation, replaced or withdrawn with it',
  'lib/files/overwrite-utils.ts': 'an upload that is about to be replaced under the same name',
  'lib/mount-index/file-ops.ts': 'the store\'s own delete, and the source of a move, whose documents follow it',
  'lib/mount-index/folder-ops.ts': 'copies that a folder copy made and takes back when it fails',
  'lib/startup/migrate-vault-physical-files.ts': 'files of an older version, removed at start-up',
  'lib/themes/drafts/store.ts': 'a theme draft is edited in the Atelier, not in Document Mode',
  'lib/wardrobe/vault-sync.ts': 'a wardrobe file of an older version, once its items have files of their own',
};

it('closes the open documents at every delete beneath the stored-file door, or says why not', () => {
  const callers = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'] })
    .filter(({ rel, text }) => !rel.includes('__tests__') && deletesBeneath(text));
  expect(callers.length).toBeGreaterThan(10);
  // Loaded when needed, by a loader of its own.
  expect(callers.map(({ rel }) => rel)).toContain('lib/characters/vault/items.ts');
  expect(callers.filter(({ rel, text }) => !(rel in LOWER_EXEMPT) && !closesEach(text, LOWER_DELETE)).map(({ rel }) => rel)).toEqual([]);
  expect(Object.keys(LOWER_EXEMPT).filter((rel) => !callers.some((caller) => caller.rel === rel))).toEqual([]);
});

it.each([
  ['a dynamic import', "const { deleteDatabaseDocument } = await import('@/lib/mount-index/database-store');\nawait deleteDatabaseDocument(id, at);", false],
  ['a loader of its own', "const core = () => import('@/lib/documents/core');\nconst { deleteDocument } = await core();\nawait deleteDocument(at);", false],
  ['a name that is only imported', "import { deleteClosingDocuments } from '@/lib/documents/core';\nimport { deleteDatabaseDocument } from '@/lib/mount-index/database-store';\nawait deleteDatabaseDocument(id, at);", false],
  ['a second delete that closes nothing', "import { deleteDatabaseDocument } from '@/lib/mount-index/database-store';\nawait deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at));\nawait deleteDatabaseDocument(id, other);", false],
  ['a second delete between a glob in a string and a later comment', "import { deleteDatabaseDocument } from '@/lib/mount-index/database-store';\nawait deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at));\nconst TOOLS = 'Tools/*.tool.json';\nawait deleteDatabaseDocument(id, other);\n/* a later comment */", false],
  ['a delete that closes', "import { deleteDatabaseDocument } from '@/lib/mount-index/database-store';\nawait deleteClosingDocuments(a, () => deleteDatabaseDocument(id, at));", true],
])('sees through %s', (_what, text, closes) => {
  expect(deletesBeneath(text)).toBe(true);
  expect(closesEach(text, LOWER_DELETE)).toBe(closes);
});

/** Callers of the index's own delete that close nothing, and why. */
const ENTRY_EXEMPT: Record<string, string> = {
  'lib/mount-index/database-store.ts': 'the store\'s own delete; its callers close',
  'lib/mount-index/folder-store-index.ts': 'the index half of a change on disk; whoever deleted the file closes',
  'lib/mount-index/scanner.ts': 'the index follows what another program did on disk',
  'lib/mount-index/conversion.ts': 'the entry of a file that had gone from disk when its store was converted',
  'lib/file-storage/character-vault-bridge.ts': 'a portrait that is about to be replaced at the same path',
  'lib/file-storage/wardrobe-image-bridge.ts': 'a picture of an item, dropped on the item\'s own page',
  'lib/characters/archive-service.ts': 'generated pictures of a character that is being archived',
};

it('closes the open documents at every delete of an index entry, or says why not', () => {
  const callers = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'] })
    .filter(({ rel, text }) => !rel.includes('__tests__') && !rel.startsWith('lib/database/repositories/') && codeOf(text).includes('.deleteWithGC('));
  expect(callers.map(({ rel }) => rel)).toContain('lib/mount-index/sync/apply-store.ts');
  expect(callers.filter(({ rel, text }) => !(rel in ENTRY_EXEMPT) && !closesEach(text, /\.deleteWithGC\(/g)).map(({ rel }) => rel)).toEqual([]);
  expect(Object.keys(ENTRY_EXEMPT).filter((rel) => !callers.some((caller) => caller.rel === rel))).toEqual([]);
});

/** What closes nothing by itself: its callers in the server hand it what does. */
it('passes watchRemoval to every sync a route runs', () => {
  const callers = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'] })
    .filter(({ rel, text }) => !rel.includes('__tests__') && rel !== 'lib/mount-index/sync/index.ts' && codeOf(text).includes('syncMountPoint('));
  expect(callers.length).toBeGreaterThan(0);
  for (const { text } of callers) expect(codeOf(text)).toMatch(/syncMountPoint\([^;]*watchRemoval/);
});

/** A call of a function that moves a file or a folder in a store, under its own name. */
const MOVE = /(?<!function |\.)\b(?:moveDatabaseFile|moveDatabaseDocument|moveDatabaseFolder|renameDocument)\(/g;

/** What a caller of those does, so that the open documents follow: once for each move. */
const FOLLOWS = /(?<!function )\b(?:sweepChatDocumentsAfter(?:Folder)?Move|followMovedFiles|followMovedFolder)\(/g;
const followsEach = (text: string): boolean => {
  const code = codeOf(text);
  return (code.match(FOLLOWS) ?? []).length >= (code.match(MOVE) ?? []).length;
};

/** Callers that sweep nothing, and why. */
const MOVE_EXEMPT: Record<string, string> = {
  'lib/mount-index/database-store.ts': 'the store\'s own moves; their callers sweep',
  'lib/documents/core/move.ts': 'the document core\'s own rename; its callers sweep',
  'lib/documents/operator-doc-http.ts': 'answers the two Document Mode rename routes, which sweep after it',
};

it('has the open documents follow every move in a store, or says why not', () => {
  const callers = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'] })
    .filter(({ text }) => (codeOf(text).match(MOVE) ?? []).length > 0);
  expect(callers.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
    'lib/scenarios/location.ts', 'lib/mount-index/item-folder-ops.ts', 'lib/mount-index/vault-projection.ts', 'lib/characters/vault/items.ts',
  ]));
  expect(callers.filter(({ rel, text }) => !(rel in MOVE_EXEMPT) && !followsEach(text)).map(({ rel }) => rel)).toEqual([]);
  expect(Object.keys(MOVE_EXEMPT).filter((rel) => !callers.some((caller) => caller.rel === rel))).toEqual([]);
});

it.each([
  ['a move that sweeps nothing', "import { sweepChatDocumentsAfterMove } from '@/lib/documents/core';\nawait moveDatabaseDocument(id, a, b);", false],
  ['a second move that sweeps nothing', 'await moveDatabaseDocument(id, a, b);\nawait sweepChatDocumentsAfterMove(at);\nawait moveDatabaseFolder(id, c, d);', false],
  ['a second move between a glob in a string and a later comment', "await moveDatabaseDocument(id, a, b);\nawait sweepChatDocumentsAfterMove(at);\nconst TOOLS = 'Tools/*.tool.json';\nawait moveDatabaseFolder(id, c, d);\n/* a later comment */", false],
  ['a move that sweeps', 'await moveDatabaseFolder(id, a, b);\nawait sweepChatDocumentsAfterFolderMove(at);', true],
])('sees through %s', (_what, text, follows) => {
  expect(followsEach(text)).toBe(follows);
});
