/**
 * A link never claims chunks that are not there (S14.P28, L319).
 *
 * Every pass that would make a file's chunks (the rescan, the scanner, the
 * reindex, the start-up text pass) goes by the link's `chunkCount` and passes
 * over a link that claims some. A link that claims chunks it does not have is
 * out of search until its file is edited.
 *
 * So the count changes with the rows, in `docMountChunks.replaceForLink`, or goes
 * to none. Code that puts rows in as they were stored elsewhere cannot do that,
 * and calls `docMountFileLinks.settleChunkCounts` when they are in. The
 * first fence fails on the next function that writes a link's count, or adds or
 * removes chunk rows, in any other way. The other two hold the calls of
 * `settleChunkCounts` to their place.
 *
 * Shipped migrations are history and exempt: each start settles the counts after them.
 */

import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence';

const LINKS = 'lib/database/repositories/doc-mount-file-links.repository.ts';
const CHUNKS = 'lib/database/repositories/doc-mount-chunks.repository.ts';
const RESTORE = 'lib/backup/restore/restore.ts';
const PHASES = 'lib/startup/phases/server.ts';

/** The writes that say what they are by themselves. */
const WRITES: readonly RegExp[] = [
  // Chunk rows, added or removed.
  /(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM)\s+["'`]?doc_mount_chunks\b/gi,
  /docMountChunks\s*\.\s*(?:create|delete|upsert|bulk)\w*\s*\(/g,
  // The count, in SQL: an update that sets it, or an insert that names it.
  /UPDATE\s+["'`]?doc_mount_file_links["'`]?\s+SET\b(?:(?!\bWHERE\b)[^;])*?\bchunkCount\s*=/gi,
  /INSERT\s+INTO\s+["'`]?doc_mount_file_links["'`]?\s*\([^)]*\bchunkCount\b/gi,
];

/** The text of a call's arguments, from the parenthesis at `open` to the one that closes it. */
function argumentsAt(code: string, open: number): string {
  let depth = 0;
  for (let at = open; at < code.length; at++) {
    if (code[at] === '(') depth++;
    else if (code[at] === ')' && --depth === 0) return code.slice(open, at);
  }
  return code.slice(open);
}

/** The writes in a file that can part a link's count from its chunk rows. */
function writesIn(file: FenceFile): Hit[] {
  const { code } = file;
  const hits: Hit[] = [];
  const add = (match: RegExpMatchArray): void => {
    hits.push({ ...hitAt(file, match.index!, match[0].length), within: enclosingFunction(file, match.index!) });
  };
  for (const pattern of WRITES) for (const match of code.matchAll(pattern)) add(match);
  // The count, through the repository; and a whole link put in as it was stored.
  for (const match of code.matchAll(/docMountFileLinks\s*\.\s*(\w+)\s*\(/g)) {
    if (match[1] === 'create' || /(?<![.\w])chunkCount\s*[:,}]/.test(argumentsAt(code, match.index + match[0].length - 1))) add(match);
  }
  return hits;
}

defineFence({
  name: "a link's chunk count, apart from its chunks",
  door: 'docMountChunks.replaceForLink, which writes the count with the rows, or docMountFileLinks.settleChunkCounts after putting in rows as they were stored elsewhere',
  roots: ['lib', 'server', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  sees: [LINKS, CHUNKS, RESTORE, 'server/main.ts'],
  find: writesIn,
  allowed: {
    [`${CHUNKS}#replaceForLink`]: 'the door: count and rows in one transaction',
    [`${LINKS}#resetLinkChunksTx`]: 'the half of the door that drops the old rows and sets the count',
    [`${LINKS}#settleChunkCounts`]: 'the door for rows that came in as they were stored elsewhere',
    [`${LINKS}#dropChunksForLinks`]: 'inside a write that puts the count at none or removes the link',
    [`${LINKS}#retireDerivedBlobState`]: 'puts the count at none with the rows dropped',
    [`${LINKS}#fanOutGroupFileId`]: 'puts the count at none with the rows dropped',
    [`${LINKS}#writeDocument`]: 'the transaction of linkDocumentContent: none for a new link, and none with the rows dropped when the text changes',
    [`${LINKS}#writeBlob`]: 'the transaction of linkBlobContent: none, for a new link',
    [`${LINKS}#addLinkAt`]: 'none, for a new link',
    [`${LINKS}#linkFilesystemFile`]: 'the count its caller hands it, and each caller is held here',
    [`${LINKS}#removeMountLinksTx`]: 'the links of the store go in the same transaction',
    'lib/database/repositories/doc-mount-blobs.repository.ts#updateExtractedText': 'new text puts the count at none, so its chunks are made again',
    'lib/doc-edit/reindex-file.ts#reindexDatabaseDocument': 'the number that replaceForLink has just written',
    'lib/mount-index/scanner.ts#recordIndexedFile': 'the number that replaceForLink has just written, or none for a new link',
    'lib/mount-index/scanner.ts#refreshUnreadableFile': 'no indexer reads the file, so its rows and its count both stay',
    'lib/mount-index/scanner.ts#indexFileOnDisk': 'a file with the bytes of an upload takes its entry: the rows and the count both stay',
    'lib/mount-index/conversion.ts#adoptDiskAsSource': 'the same bytes, now on disk: the rows and the count both stay',
    'lib/mount-index/folder-store-index.ts#closeArrivingFile': 'none, for a new link that has no chunks yet',
    'lib/mount-index/orphan-store-reaper.ts#reapOrphanedStoreChildren': 'only chunks whose link is gone',
    [`${RESTORE}#restoreArchive`]: 'rows as the archive holds them, settled when all are in (the next fence)',
  },
  catches: [
    'db.exec(`DELETE FROM doc_mount_chunks WHERE linkId = ?`)',
    'await repos.docMountChunks.deleteByLinkId(id)',
    'await repos.docMountChunks.create(row)',
    'db.prepare(`UPDATE doc_mount_file_links SET folderId = ?, chunkCount = ? WHERE id = ?`)',
    'repos.docMountFileLinks.update(id, { note: f(x), chunkCount: 4 })',
    'repos.docMountFileLinks.update(id, { lastModified, chunkCount })',
    'repos.docMountFileLinks.create(link)',
  ],
  passes: [
    'db.prepare(`UPDATE doc_mount_file_links SET folderId = ? WHERE chunkCount = 0`)',
    'repos.docMountFileLinks.update(id, { folderId }); show({ chunkCount: 4 })',
    'repos.docMountChunks.replaceForLink(id, store, chunks)',
  ],
});

const SETTLES = 'docMountFileLinks.settleChunkCounts(';

defineFence({
  name: 'whole links and chunks put in, and the counts not settled after the last',
  door: 'docMountFileLinks.settleChunkCounts, once the links and the chunks are all in',
  roots: ['lib', 'server', 'scripts', 'packages/quilltap/lib'],
  extensions: ['.ts', '.mts', '.js', '.mjs'],
  sees: [RESTORE],
  find: (file) => {
    const settled = file.code.lastIndexOf(SETTLES);
    return [...file.code.matchAll(/(?:docMountFileLinks|docMountChunks)\s*\.\s*create\s*\(/g)]
      .filter((match) => match.index > settled)
      .map((match) => hitAt(file, match.index, match[0].length));
  },
  catches: [
    'await repos.docMountChunks.create(row)',
    'await repos.docMountFileLinks.settleChunkCounts(); await repos.docMountFileLinks.create(link)',
  ],
  passes: ['await repos.docMountChunks.create(row); await repos.docMountFileLinks.settleChunkCounts()'],
});

defineFence({
  name: 'a start-up scan of the stores before the counts are settled',
  door: 'docMountFileLinks.settleChunkCounts before the first pass that trusts the counts',
  roots: [PHASES],
  sees: [PHASES],
  find: (file) => {
    const settled = file.code.indexOf(SETTLES);
    return [...file.code.matchAll(/\b(?:scanAllMountPoints|backfillUploadBlobText)\s*\(/g)]
      .filter((match) => settled === -1 || match.index < settled)
      .map((match) => hitAt(file, match.index, match[0].length));
  },
  catches: [
    "await scanAllMountPoints({ only: 'database' })",
    'await backfillUploadBlobText(); await repos.docMountFileLinks.settleChunkCounts()',
  ],
  passes: ["await repos.docMountFileLinks.settleChunkCounts(); await scanAllMountPoints({ only: 'database' })"],
});
