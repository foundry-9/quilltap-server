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
 * for the rows an instance already has, and a backup restore
 * (`lib/backup/restore/restore.ts`, step 22g-bis), which writes rows
 * as the backup held them and runs no migrations. It works on a mount-index
 * handle the caller holds, and logs nothing itself.
 *
 * @module migrations/lib/held-markdown-policy
 */

import type { Database as DatabaseType } from 'better-sqlite3';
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
  /** Told of each file that could not be read or closed, and was left as it was. */
  onSkipped?: (linkId: string, error: unknown) => void;
  onProgress?: (done: number, total: number) => void;
}

/** Close what the files' own frontmatter closes. Each file is a transaction of its own. */
export function closeHeldMarkdownByFrontmatter(
  db: DatabaseType,
  { stampUpdatedAt, onSkipped, onProgress }: HeldMarkdownPolicyOptions,
): { read: number; closed: number; skipped: number } {
  const counts = { read: 0, closed: 0, skipped: 0 };
  const links = openHeldMarkdown(db);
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
