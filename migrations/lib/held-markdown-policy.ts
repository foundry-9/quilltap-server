/**
 * Close to characters the Markdown files a store keeps in the database whose own
 * frontmatter closes them (`character_read`, `character_write`, `embed`) and
 * whose link does not say so.
 *
 * Until 5.0.4 an uploaded Markdown file was filed with open flags whatever it
 * said, and frontmatter saved with Windows line ends or a byte order mark was
 * not read at all. The writers derive the flags from the text now; this is for
 * the rows they wrote before. A hard link of such a file under a name that is
 * not Markdown (`notes.txt`) holds the same text and is closed with it, the rule
 * of `memberPolicy` in the links repository.
 *
 * It only ever closes a flag, the rule the scanner and
 * `add-doc-mount-file-policy-flags-v1` follow, so it may run any number of
 * times. A file on disk is left to the scanner, which closes an unchanged one
 * the same way at the next scan. Which files those are is a question for the
 * store as well as the content row: in a database-backed store a row can still
 * say `filesystem` (`resolveLinkSources`), and no scan ever comes for it.
 *
 * It has two callers: the migration `close-held-markdown-by-frontmatter-v1`,
 * for the rows an instance already has, and the repair a backup restore runs
 * over the rows it wrote (`migrations/lib/row-repairs/closed-files.ts`). It works
 * on a mount-index handle the caller holds, and logs nothing itself.
 *
 * A second pass, {@link closeHeldTextByFrontmatter}, does the like for the text
 * files that are not Markdown; what it goes by, and why, is said there.
 *
 * @module migrations/lib/held-markdown-policy
 */

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { opensWithFrontmatter } from '../../lib/doc-edit/markdown-parser';
import { isEvictedCloudPlaceholder } from '../../lib/files/cloud-placeholder';
import { PathOutsideBaseError, resolveInsideSync } from '../../lib/paths/resolve-inside';
import { policyFor, strictestPolicy, type DocumentPolicy } from '../../lib/doc-edit/document-policy';
import { detectNativeText } from '../../lib/mount-index/path-utils';
import { tableExists } from './missing-folder-refs';

const REQUIRED_COLUMNS: Record<string, readonly string[]> = {
  doc_mount_file_links: [
    'id', 'fileId', 'relativePath', 'allowEmbed', 'allowCharacterRead', 'allowCharacterWrite', 'updatedAt',
  ],
  doc_mount_files: ['id', 'source'],
};

/**
 * Files the database holds with a flag still open: only those can need closing.
 * `grouped`: the table has the hard-link column, which a very old one has not.
 */
const openHeldLinksSql = (grouped: boolean, stores: boolean): string => `
  SELECT l.id, l.fileId, l.relativePath, ${grouped ? 'l.linkGroupId' : 'NULL AS linkGroupId'},
         l.allowEmbed, l.allowCharacterRead, l.allowCharacterWrite
    FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
         ${stores ? 'LEFT JOIN doc_mount_points m ON m.id = l.mountPointId' : ''}
   WHERE (f.source = 'database'${stores ? " OR m.mountType = 'database'" : ''})
     AND (l.allowEmbed <> 0 OR l.allowCharacterRead <> 0 OR l.allowCharacterWrite <> 0)`;

interface OpenLink {
  id: string;
  fileId: string;
  relativePath: string;
  linkGroupId: string | null;
  allowEmbed: number;
  allowCharacterRead: number;
  allowCharacterWrite: number;
}

const columnsOf = (db: DatabaseType, table: string): Set<string> => new Set(
  (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name));

const isMarkdownName = (relativePath: string): boolean => detectNativeText(relativePath) === 'markdown';

/** The hard-link groups with a member that is Markdown by its name, open or closed: their text has frontmatter. */
function markdownGroups(db: DatabaseType): Set<string> {
  const members = db.prepare(
    'SELECT linkGroupId, relativePath FROM doc_mount_file_links WHERE linkGroupId IS NOT NULL',
  ).all() as Array<{ linkGroupId: string; relativePath: string }>;
  return new Set(members.filter((member) => isMarkdownName(member.relativePath)).map((member) => member.linkGroupId));
}

function openHeldMarkdown(db: DatabaseType): OpenLink[] {
  for (const [table, columns] of Object.entries(REQUIRED_COLUMNS)) {
    if (!tableExists(db, table)) return [];
    const present = columnsOf(db, table);
    if (!columns.every((column) => present.has(column))) return [];
  }
  const linkColumns = columnsOf(db, 'doc_mount_file_links');
  const grouped = linkColumns.has('linkGroupId');
  const stores = linkColumns.has('mountPointId') && columnsOf(db, 'doc_mount_points').has('mountType');
  const groups = grouped ? markdownGroups(db) : new Set<string>();
  return (db.prepare(openHeldLinksSql(grouped, stores)).all() as OpenLink[])
    .filter((link) => isMarkdownName(link.relativePath) || (link.linkGroupId !== null && groups.has(link.linkGroupId)));
}

/** Whether the database holds any Markdown file, or hard link of one, that may need closing. */
export function hasOpenHeldMarkdown(db: DatabaseType): boolean {
  return openHeldMarkdown(db).length > 0;
}

export interface HeldMarkdownPolicyOptions {
  /** As for `repairMissingFolderRefs`: a restore says false, to keep the archived dates. */
  stampUpdatedAt: boolean;
  /** The links to read; all of them when it is left out. A restore names the ones it wrote. */
  inScope?: (linkId: string) => boolean;
  /** Told of each file that could not be read or closed, and was left as it was. */
  onSkipped?: (linkId: string, error: unknown) => void;
  onProgress?: (done: number, total: number) => void;
}

/** Close what the files' own frontmatter closes. Each file is a transaction of its own. */
export function closeHeldMarkdownByFrontmatter(
  db: DatabaseType,
  { stampUpdatedAt, inScope, onSkipped, onProgress }: HeldMarkdownPolicyOptions,
): { read: number; closed: number; skipped: number } {
  const counts = { read: 0, closed: 0, skipped: 0 };
  const links = openHeldMarkdown(db).filter((link) => inScope?.(link.id) ?? true);
  if (links.length === 0) return counts;

  const documentText = tableExists(db, 'doc_mount_documents')
    ? db.prepare('SELECT content AS held FROM doc_mount_documents WHERE fileId = ?') : null;
  const uploadBytes = tableExists(db, 'doc_mount_blobs')
    ? db.prepare('SELECT data AS held FROM doc_mount_blobs WHERE fileId = ?') : null;
  const textOf = (fileId: string): string | null => {
    for (const statement of [documentText, uploadBytes]) {
      const held = (statement?.get(fileId) as { held: string | Buffer | null } | undefined)?.held;
      if (held !== undefined && held !== null) return typeof held === 'string' ? held : held.toString('utf-8');
    }
    return null;
  };
  const close = db.prepare(
    `UPDATE doc_mount_file_links
        SET allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?, updatedAt = COALESCE(?, updatedAt)
      WHERE id = ?`,
  );
  // A file that is not to be embedded keeps no vectors (the first backfill's rule).
  const clearVectors = tableExists(db, 'doc_mount_chunks')
    ? db.prepare('UPDATE doc_mount_chunks SET embedding = NULL WHERE linkId = ? AND embedding IS NOT NULL') : null;
  const stamp = stampUpdatedAt ? new Date().toISOString() : null;

  links.forEach((link, index) => {
    try {
      const text = textOf(link.fileId);
      if (text === null) throw new Error('the database holds no text or bytes for the file');
      counts.read += 1;
      const now: DocumentPolicy = {
        embed: link.allowEmbed !== 0, characterRead: link.allowCharacterRead !== 0, characterWrite: link.allowCharacterWrite !== 0,
      };
      const { embed, characterRead, characterWrite } = strictestPolicy(now, policyFor(link.relativePath, 'markdown', text));
      const closes = embed !== now.embed || characterRead !== now.characterRead || characterWrite !== now.characterWrite;
      if (closes) {
        db.transaction(() => {
          close.run(embed ? 1 : 0, characterRead ? 1 : 0, characterWrite ? 1 : 0, stamp, link.id);
          if (!embed) clearVectors?.run(link.id);
        })();
        counts.closed += 1;
      }
    } catch (error) {
      counts.skipped += 1;
      onSkipped?.(link.id, error);
    }
    onProgress?.(index + 1, links.length);
  });
  return counts;
}

// ============================================================================
// Text files that are not Markdown
// ============================================================================

/**
 * What {@link closeHeldTextByFrontmatter} looks at: links of text files that are
 * not Markdown by name, with a flag it could close still open. `held` is true
 * where the database has the text; elsewhere the file is in the store's folder.
 */
interface OpenTextLink extends OpenLink {
  mountPointId: string;
  held: boolean;
  basePath: string | null;
}

const openTextLinksSql = (grouped: boolean): string => `
  SELECT l.id, l.fileId, l.relativePath, l.mountPointId, ${grouped ? 'l.linkGroupId' : 'NULL AS linkGroupId'},
         l.allowEmbed, l.allowCharacterRead, l.allowCharacterWrite,
         (f.source = 'database' OR m.mountType = 'database') AS held, m.basePath
    FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
         JOIN doc_mount_points m ON m.id = l.mountPointId
   WHERE l.allowCharacterRead <> 0 OR l.allowCharacterWrite <> 0`;

/** A text file by its name, and not a Markdown one: the names whose text nothing reads for frontmatter. */
const isOtherTextName = (relativePath: string): boolean => {
  const type = detectNativeText(relativePath);
  return type !== null && type !== 'markdown';
};

/**
 * Whether the mount index has the tables and columns the pass reads. The
 * migration runs whenever it has, also where no text file is open yet, so that
 * the pass is settled at the first start and never comes later for a file that
 * was made, open by the rule of the day, after it.
 */
export function canReadOtherText(db: DatabaseType): boolean {
  const required: Record<string, readonly string[]> = {
    ...REQUIRED_COLUMNS,
    doc_mount_file_links: [...REQUIRED_COLUMNS.doc_mount_file_links, 'mountPointId'],
    doc_mount_points: ['id', 'mountType', 'basePath'],
  };
  for (const [table, columns] of Object.entries(required)) {
    if (!tableExists(db, table)) return false;
    const present = columnsOf(db, table);
    if (!columns.every((column) => present.has(column))) return false;
  }
  return true;
}

function openOtherText(db: DatabaseType): OpenTextLink[] {
  if (!canReadOtherText(db)) return [];
  const grouped = columnsOf(db, 'doc_mount_file_links').has('linkGroupId');
  return (db.prepare(openTextLinksSql(grouped)).all() as Array<Omit<OpenTextLink, 'held'> & { held: number | null }>)
    .filter((link) => isOtherTextName(link.relativePath))
    // A content row that does not say where its bytes are is a file on disk, where the store has a folder.
    .map((link) => ({ ...link, held: link.held === 1 }));
}

/** How much of a file on disk is read for its frontmatter: the block is at the top, and no file is read whole for this. */
const FRONTMATTER_HEAD_BYTES = 64 * 1024;

/**
 * What a look at a file in a store's folder gave. `looked: false` is not "no
 * frontmatter": the file could not be asked, and the index is asked for the text
 * it last read there.
 */
type DiskLook = { looked: true; head: string | null } | { looked: false; reason: string };

/** Whether a store's folder is there to look in; asked once for each folder. */
function folderIsThere(basePath: string, known: Map<string, boolean>): boolean {
  let there = known.get(basePath);
  if (there === undefined) {
    try {
      there = fs.statSync(basePath).isDirectory();
    } catch {
      there = false;
    }
    known.set(basePath, there);
  }
  return there;
}

/**
 * The top of a file in a store's folder, when it starts as frontmatter does.
 * Looked at, with nothing to say: a file that does not start so, one that is
 * gone while its store's folder is there, and one that is no regular file (the
 * scanner indexes no symbolic link). Not looked at: a store whose folder is away,
 * a path that leaves the folder by its own letters or through a symbolic link
 * (`resolveInsideSync`, never a comparison of strings), a file a cloud provider
 * has evicted (reading it would download it), and one that cannot be read.
 */
function frontmatterHeadOnDisk(basePath: string | null, relativePath: string, folders: Map<string, boolean>): DiskLook {
  if (!basePath) return { looked: false, reason: 'its store has no folder' };
  if (!folderIsThere(basePath, folders)) return { looked: false, reason: 'the folder of its store is not there' };
  let file: number | null = null;
  try {
    const absolutePath = resolveInsideSync(basePath, relativePath, { realpath: true, allowBase: false });
    const stat = fs.lstatSync(absolutePath);
    if (!stat.isFile()) return { looked: true, head: null };
    if (isEvictedCloudPlaceholder(stat)) return { looked: false, reason: 'a cloud provider holds it' };
    file = fs.openSync(absolutePath, 'r');
    const start = Buffer.alloc(16);
    if (!opensWithFrontmatter(start.toString('utf-8', 0, fs.readSync(file, start, 0, 16, 0)))) return { looked: true, head: null };
    const head = Buffer.alloc(Math.min(stat.size, FRONTMATTER_HEAD_BYTES));
    return { looked: true, head: head.toString('utf-8', 0, fs.readSync(file, head, 0, head.length, 0)) };
  } catch (error) {
    if (error instanceof PathOutsideBaseError) return { looked: false, reason: 'its path leaves the folder of its store' };
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { looked: true, head: null };
    return { looked: false, reason: code ?? (error instanceof Error ? error.message : String(error)) };
  } finally {
    if (file !== null) fs.closeSync(file);
  }
}

/** A file the pass names to its caller. */
export interface OtherTextLinkRef {
  linkId: string;
  mountPointId: string;
  relativePath: string;
}

export interface OtherTextPolicyOptions extends Omit<HeldMarkdownPolicyOptions, 'onSkipped'> {
  /** Told of each file that could not be read or closed, and was left as it was. */
  onSkipped?: (link: OtherTextLinkRef, error: unknown) => void;
  /** Told of each file that was closed, so that the owner can find it. */
  onClosed?: (link: OtherTextLinkRef) => void;
  /** Told of each file on disk that could not be looked at and of which the index holds no text: it stays as it was. */
  onUnread?: (link: OtherTextLinkRef, reason: string) => void;
}

/** How many files are read between two turns of the event loop: a store can hold tens of thousands. */
const FILES_BETWEEN_YIELDS = 200;

/**
 * Close to characters the text files that are not Markdown (`notes.txt`) and whose
 * own text starts with frontmatter that says `character_read: false` or
 * `character_write: false`, in the database and in the folders of the stores.
 *
 * Such a file is closed only by its flags: it was a closed Markdown file once, or
 * a hard link or a copy of one. Until 5.0.4 a save or an import of one wrote open
 * flags, and nothing is left that tells those files from a text file that was
 * never closed. So this goes by the text alone, once: the two keys are Quilltap's
 * own, and a file that carries one was meant to be closed. `embed` is not asked.
 * A YAML file also starts with `---`, and may hold a key of that name for a
 * reason of its own. A file closed to reading loses its vectors, as anywhere.
 *
 * A file on disk that cannot be looked at now (its store's folder is away, a
 * cloud provider holds it, it cannot be read) is judged by the text the index
 * last read from it, its first chunk, where that chunk can answer (`indexedTop`).
 * One with no such text is counted as `unread` and named to the caller: it is
 * not "nothing to close", and nothing comes back for it. A chunk has no white
 * space before it, so a file with a blank line above such a block, which is no
 * frontmatter to any reader, is closed when it is judged this way.
 *
 * It only ever lowers a flag, in the write itself, so it may run any number of
 * times and beside other writers. It has two callers, as
 * {@link closeHeldMarkdownByFrontmatter} has: the migration
 * `close-other-text-by-frontmatter-v1`, and the repair a restore runs for a
 * backup from before it, over the rows that restore wrote (`inScope`).
 */
export async function closeHeldTextByFrontmatter(
  db: DatabaseType,
  { stampUpdatedAt, onSkipped, onProgress, onClosed, onUnread, inScope }: OtherTextPolicyOptions,
): Promise<{ read: number; closed: number; skipped: number; unread: number }> {
  const counts = { read: 0, closed: 0, skipped: 0, unread: 0 };
  const links = openOtherText(db).filter((link) => inScope?.(link.id) ?? true);
  if (links.length === 0) return counts;

  const documentText = tableExists(db, 'doc_mount_documents')
    ? db.prepare('SELECT content AS held FROM doc_mount_documents WHERE fileId = ?') : null;
  const uploadBytes = tableExists(db, 'doc_mount_blobs')
    ? db.prepare('SELECT data AS held FROM doc_mount_blobs WHERE fileId = ?') : null;
  const heldText = (fileId: string): string | null => {
    for (const statement of [documentText, uploadBytes]) {
      const held = (statement?.get(fileId) as { held: string | Buffer | null } | undefined)?.held;
      if (held !== undefined && held !== null) return typeof held === 'string' ? held : held.toString('utf-8');
    }
    return null;
  };
  const chunkColumns = tableExists(db, 'doc_mount_chunks') ? columnsOf(db, 'doc_mount_chunks') : new Set<string>();
  const firstChunk = ['linkId', 'chunkIndex', 'content'].every((column) => chunkColumns.has(column))
    ? db.prepare('SELECT content FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex LIMIT 1') : null;
  const chunksOf = firstChunk ? db.prepare('SELECT COUNT(*) AS n FROM doc_mount_chunks WHERE linkId = ?') : null;
  /**
   * The top of the text the index last read from a file, where it can answer for
   * the file; null where it cannot. A file's only chunk is its text, less the
   * white space around it. The first of several may have been cut inside a long
   * paragraph and joined again with spaces, which can take the block's line ends
   * and with them its meaning: such a chunk is believed when it closes the file,
   * and not when it seems to say nothing. A chunk that does not start as
   * frontmatter does is the top of a file that does not either.
   */
  const indexedTop = (linkId: string): string | null => {
    const content = (firstChunk?.get(linkId) as { content: unknown } | undefined)?.content;
    if (typeof content !== 'string') return null;
    if (!content.startsWith('---')) return content;
    if ((chunksOf?.get(linkId) as { n: number } | undefined)?.n === 1) return content;
    const { characterRead, characterWrite } = policyFor(null, 'markdown', content);
    return characterRead && characterWrite ? null : content;
  };
  // Only ever lower: another writer may have closed a flag since the row was read.
  const close = db.prepare(
    `UPDATE doc_mount_file_links
        SET allowEmbed = MIN(COALESCE(allowEmbed, 1), ?),
            allowCharacterRead = MIN(COALESCE(allowCharacterRead, 1), ?),
            allowCharacterWrite = MIN(COALESCE(allowCharacterWrite, 1), ?),
            updatedAt = COALESCE(?, updatedAt)
      WHERE id = ?`,
  );
  const clearVectors = chunkColumns.has('embedding')
    ? db.prepare('UPDATE doc_mount_chunks SET embedding = NULL WHERE linkId = ? AND embedding IS NOT NULL') : null;
  const stamp = stampUpdatedAt ? new Date().toISOString() : null;
  const folders = new Map<string, boolean>();

  /** The text to judge a link by; `undefined` when there is none to be had. */
  const textOf = (link: OpenTextLink): string | null | undefined => {
    if (link.held) {
      const text = heldText(link.fileId);
      if (text === null) throw new Error('the database holds no text or bytes for the file');
      return text;
    }
    const disk = frontmatterHeadOnDisk(link.basePath, link.relativePath, folders);
    if (disk.looked) return disk.head;
    const indexed = indexedTop(link.id);
    if (indexed !== null) return indexed;
    counts.unread += 1;
    onUnread?.({ linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath }, disk.reason);
    return undefined;
  };

  for (let index = 0; index < links.length; index += 1) {
    const link = links[index];
    try {
      const text = textOf(link);
      if (typeof text === 'string' && opensWithFrontmatter(text)) {
        counts.read += 1;
        const asked = policyFor(link.relativePath, 'markdown', text);
        const characterRead = link.allowCharacterRead !== 0 && asked.characterRead;
        const characterWrite = link.allowCharacterWrite !== 0 && asked.characterWrite;
        // Only what closing it to reading takes with it: `embed` alone is not this pass's to read.
        const embed = link.allowEmbed !== 0 && characterRead;
        const closes = characterRead !== (link.allowCharacterRead !== 0) || characterWrite !== (link.allowCharacterWrite !== 0);
        if (closes) {
          db.transaction(() => {
            close.run(embed ? 1 : 0, characterRead ? 1 : 0, characterWrite ? 1 : 0, stamp, link.id);
            if (!embed) clearVectors?.run(link.id);
          })();
          counts.closed += 1;
          onClosed?.({ linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath });
        }
      }
    } catch (error) {
      counts.skipped += 1;
      onSkipped?.({ linkId: link.id, mountPointId: link.mountPointId, relativePath: link.relativePath }, error);
    }
    onProgress?.(index + 1, links.length);
    // So that the loading screen is drawn, and a restore does not hold every request of a running server.
    if (index % FILES_BETWEEN_YIELDS === FILES_BETWEEN_YIELDS - 1) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return counts;
}
