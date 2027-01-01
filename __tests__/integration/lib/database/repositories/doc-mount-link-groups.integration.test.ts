/**
 * Hard-link groups: a write through one member of a deliberate link group must
 * repoint every member (POSIX hard-link semantics), while links that merely
 * share a content-addressed fileId must still fork on write.
 *
 * That second half is the load-bearing one. Content rows are keyed by sha256,
 * so unrelated files with identical bytes (an empty file, a boilerplate header)
 * share a fileId by coincidence — in the wild a single row was shared by 36
 * character vaults. Propagating writes on a shared fileId would rewrite all of
 * them; propagating only within a linkGroupId is what makes the fix safe.
 *
 * Runs the *real* repository against a real in-memory SQLite DB (mirrors
 * doc-mount-file-links-policy.integration.test.ts) so the raw INSERT/UPDATE and
 * the FK cascade are exercised end-to-end.
 *
 * Guards:
 *   - lib/database/repositories/doc-mount-file-links.repository.ts
 *     (fanOutGroupFileId, gcOrphanedFileRow, bindLinkGroup,
 *      findByLinkGroupId, deleteWithGC group teardown)
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import path from 'path';
import { createHash } from 'crypto';

function loadDriver(): any {
  try {
    return require(path.join(
      __dirname, '..', '..', '..', '..', '..',
      'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers'
    ));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(__dirname, '..', '..', '..', '..', '..', 'node_modules', 'better-sqlite3'));
    }
  }
}
const Database = loadDriver();

import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');

const V1 = '# Ansible Security Architecture\nFirst revision.';
const V2 = '# Ansible Security Architecture\nSecond revision, materially longer.';

let db: any;
let links: DocMountFileLinksRepository;

/** Write a text document to (mount, path) and return the resulting link. */
async function writeDoc(mountPointId: string, relativePath: string, content: string) {
  const { link } = await links.linkDocumentContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
  });
  return link;
}

function linkRow(linkId: string) {
  return db
    .prepare('SELECT id, fileId, linkGroupId, plainTextLength FROM doc_mount_file_links WHERE id = ?')
    .get(linkId) as { id: string; fileId: string; linkGroupId: string | null; plainTextLength: number };
}

function contentOf(linkId: string): string | undefined {
  const row = db.prepare(
    `SELECT d.content AS content FROM doc_mount_file_links l
     JOIN doc_mount_documents d ON d.fileId = l.fileId
     WHERE l.id = ?`
  ).get(linkId) as { content: string } | undefined;
  return row?.content;
}

function fileRowExists(fileId: string): boolean {
  return db.prepare('SELECT 1 AS ok FROM doc_mount_files WHERE id = ?').get(fileId) !== undefined;
}

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  // Production opens the mount index with FKs on; the orphan sweep relies on
  // doc_mount_documents cascading off doc_mount_files.
  db.pragma('foreign_keys = ON');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

/** The store table, with the columns the fan-out asks, each store switched on and idle. */
const stores = (kinds: Record<string, string>) => {
  db.exec(`CREATE TABLE doc_mount_points
    (id TEXT PRIMARY KEY, name TEXT, mountType TEXT, storeType TEXT DEFAULT 'documents', enabled INTEGER DEFAULT 1, conversionStatus TEXT DEFAULT 'idle', scanStatus TEXT DEFAULT 'idle')`);
  for (const [id, kind] of Object.entries(kinds)) db.prepare('INSERT INTO doc_mount_points (id, name, mountType) VALUES (?, ?, ?)').run(id, id, kind);
};

describe('links that merely share a deduped fileId still fork on write', () => {
  it('writing one of two coincidentally-identical files leaves the other untouched', async () => {
    // Two unrelated documents in two stores that happen to have identical
    // bytes — the content-addressed store puts them on one file row.
    const a = await writeDoc('mp-1', 'a.md', V1);
    const b = await writeDoc('mp-2', 'b.md', V1);
    expect(linkRow(a.id).fileId).toBe(linkRow(b.id).fileId);
    expect(linkRow(a.id).linkGroupId).toBeNull();

    await writeDoc('mp-1', 'a.md', V2);

    expect(linkRow(a.id).fileId).not.toBe(linkRow(b.id).fileId);
    expect(contentOf(a.id)).toBe(V2);
    expect(contentOf(b.id)).toBe(V1);
  });

  it('the abandoned content row survives while another link still holds it', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    const b = await writeDoc('mp-2', 'b.md', V1);
    const sharedFileId = linkRow(a.id).fileId;

    await writeDoc('mp-1', 'a.md', V2);

    expect(fileRowExists(sharedFileId)).toBe(true);
    expect(linkRow(b.id).fileId).toBe(sharedFileId);
  });

  it('the abandoned content row is collected when nothing references it', async () => {
    const a = await writeDoc('mp-1', 'solo.md', V1);
    const oldFileId = linkRow(a.id).fileId;

    await writeDoc('mp-1', 'solo.md', V2);

    expect(fileRowExists(oldFileId)).toBe(false);
    // The document payload cascades away with its file row.
    const doc = db.prepare('SELECT 1 AS ok FROM doc_mount_documents WHERE fileId = ?').get(oldFileId);
    expect(doc).toBeUndefined();
  });
});

describe('deliberate hard-link groups move together', () => {
  it('a write through one member repoints every member', async () => {
    const a = await writeDoc('mp-1', 'Knowledge/doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    const groupId = await links.bindLinkGroup(a.id, b.id);
    expect(groupId).toBeTruthy();

    await writeDoc('mp-1', 'Knowledge/doc.md', V2);

    expect(linkRow(a.id).fileId).toBe(linkRow(b.id).fileId);
    expect(contentOf(a.id)).toBe(V2);
    expect(contentOf(b.id)).toBe(V2);
    // Text-shaped columns follow the content.
    expect(linkRow(b.id).plainTextLength).toBe(V2.length);
  });

  it('propagates in either direction', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    // Write through the *other* member this time.
    await writeDoc('mp-2', 'doc.md', V2);

    expect(contentOf(a.id)).toBe(V2);
    expect(contentOf(b.id)).toBe(V2);
  });

  it('reports the repointed siblings back to the caller for re-chunking', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    const { groupSiblings } = await links.linkDocumentContent({
      mountPointId: 'mp-1',
      relativePath: 'doc.md',
      fileName: 'doc.md',
      folderId: null,
      fileType: 'markdown',
      content: V2,
      contentSha256: sha(V2),
      plainTextLength: V2.length,
      fileSizeBytes: Buffer.byteLength(V2, 'utf-8'),
    });

    expect(groupSiblings).toHaveLength(1);
    expect(groupSiblings[0]).toMatchObject({ id: b.id, mountPointId: 'mp-2', relativePath: 'doc.md' });
  });

  it('linking a third location extends the existing group rather than splitting it', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    const c = await writeDoc('mp-3', 'doc.md', V1);

    const first = await links.bindLinkGroup(a.id, b.id);
    const second = await links.bindLinkGroup(a.id, c.id);
    expect(second).toBe(first);

    await writeDoc('mp-3', 'doc.md', V2);

    expect(contentOf(a.id)).toBe(V2);
    expect(contentOf(b.id)).toBe(V2);
    expect(contentOf(c.id)).toBe(V2);
    expect(await links.findByLinkGroupId(first!)).toHaveLength(3);
  });

  it('collects the content row the whole group abandoned', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);
    const oldFileId = linkRow(a.id).fileId;

    await writeDoc('mp-1', 'doc.md', V2);

    expect(fileRowExists(oldFileId)).toBe(false);
  });
});

describe('group teardown on unlink', () => {
  it('clears the group id once a single member is left', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    await links.deleteWithGC(b.id);

    expect(linkRow(a.id).linkGroupId).toBeNull();
  });

  it('keeps the group intact while two or more members remain', async () => {
    const a = await writeDoc('mp-1', 'doc.md', V1);
    const b = await writeDoc('mp-2', 'doc.md', V1);
    const c = await writeDoc('mp-3', 'doc.md', V1);
    const groupId = await links.bindLinkGroup(a.id, b.id);
    await links.bindLinkGroup(a.id, c.id);

    await links.deleteWithGC(c.id);

    expect(linkRow(a.id).linkGroupId).toBe(groupId);
    expect(linkRow(b.id).linkGroupId).toBe(groupId);
  });
});

describe('a pre-migration table is aligned rather than read as empty', () => {
  it('finds documents on a links table that has no linkGroupId column yet', async () => {
    // Reproduces the live failure: code that names linkGroupId reached a
    // database whose migration had not run. safeQuery swallowed "no such
    // column" into a null result, so every document read as not-found and
    // `docs link` reported a file that plainly existed as missing.
    const a = await writeDoc('mp-1', 'doc.md', V1);

    // Drop the column the way an un-migrated database would have it, and clear
    // the repositories' one-shot init flags so the next call re-runs alignment.
    db.exec('DROP INDEX IF EXISTS idx_doc_mount_file_links_linkGroupId');
    db.exec('ALTER TABLE doc_mount_file_links DROP COLUMN linkGroupId');
    const cols = db.pragma('table_info(doc_mount_file_links)') as Array<{ name: string }>;
    expect(cols.some(c => c.name === 'linkGroupId')).toBe(false);

    const freshLinks = new DocMountFileLinksRepository();
    const found = await freshLinks.findByMountPointAndPath('mp-1', 'doc.md');

    expect(found).not.toBeNull();
    expect(found!.id).toBe(a.id);
    // …and the column is back, so group writes work from here on.
    const after = db.pragma('table_info(doc_mount_file_links)') as Array<{ name: string }>;
    expect(after.some(c => c.name === 'linkGroupId')).toBe(true);
  });
});

describe('blob groups share bytes but keep per-link metadata', () => {
  const bytesV1 = Buffer.from('binary-one');
  const bytesV2 = Buffer.from('binary-two-and-longer');

  async function writeBlob(mountPointId: string, relativePath: string, data: Buffer, description: string) {
    const { link } = await links.linkBlobContent({
      mountPointId,
      relativePath,
      fileName: path.posix.basename(relativePath),
      folderId: null,
      originalFileName: path.posix.basename(relativePath),
      originalMimeType: 'image/webp',
      storedMimeType: 'image/webp',
      sha256: createHash('sha256').update(data).digest('hex'),
      data,
      description,
    });
    return link;
  }

  it('repoints the group but does not overwrite a sibling description', async () => {
    const a = await writeBlob('mp-1', 'img.webp', bytesV1, 'the Lantern’s backdrop');
    const b = await writeBlob('mp-2', 'img.webp', bytesV1, 'Friday’s keepsake');
    await links.bindLinkGroup(a.id, b.id);

    await writeBlob('mp-1', 'img.webp', bytesV2, 'the Lantern’s backdrop, revised');

    // Bytes are shared…
    expect(linkRow(a.id).fileId).toBe(linkRow(b.id).fileId);
    // …but each consumer keeps its own caption.
    const bDesc = db.prepare('SELECT description FROM doc_mount_file_links WHERE id = ?').get(b.id) as
      { description: string };
    expect(bDesc.description).toBe('Friday’s keepsake');
  });
});

describe('the browser listing (listForBrowser)', () => {
  it('omits extracted text and counts every link sharing the content row', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    await writeDoc('mp-2', 'b.md', V1);
    await writeDoc('mp-1', 'c.md', V2);
    await links.bindLinkGroup(a.id, (await writeDoc('mp-3', 'g.md', V1)).id);

    const rows = await links.listForBrowser('mp-1');
    const byPath = new Map(rows.map((r) => [r.relativePath, r]));
    expect(byPath.get('a.md')?.linkCount).toBe(3);
    expect(byPath.get('a.md')?.linkGroupId).toBeTruthy();
    expect(byPath.get('c.md')?.linkCount).toBe(1);
    expect(byPath.get('c.md')?.linkGroupId).toBeNull();
    expect(rows.every((r) => !('extractedText' in r))).toBe(true);
  });
});

describe('a link that moves to another group (S9.P4, L183)', () => {
  const groupOf = (id: string) => linkRow(id).linkGroupId;
  const groupsOfOne = () => db.prepare(
    'SELECT linkGroupId FROM doc_mount_file_links WHERE linkGroupId IS NOT NULL GROUP BY linkGroupId HAVING COUNT(*) = 1'
  ).all();

  it.each([
    ['the member that moves is named second', false],
    ['the member that moves is named first', true],
  ])('leaves no group of one: %s', async (_order, swapped) => {
    const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map((name) => writeDoc('mp-1', `${name}.md`, V1)));
    await links.bindLinkGroup(a.id, b.id);
    await links.bindLinkGroup(c.id, d.id);
    const [stays, moves] = swapped ? [c, a] : [a, c];
    const leftBehind = swapped ? b : d;

    const groupId = await links.bindLinkGroup(stays.id, moves.id);

    expect(groupId).toBeTruthy();
    expect(groupOf(moves.id)).toBe(groupId);
    expect(groupOf(stays.id)).toBe(groupId);
    expect(groupOf(leftBehind.id)).toBeNull();
    expect(groupsOfOne()).toEqual([]);
    // The one left behind is a file of its own: a write to the group leaves it.
    await writeDoc('mp-1', stays.relativePath, V2);
    expect(contentOf(moves.id)).toBe(V2);
    expect(contentOf(leftBehind.id)).toBe(V1);
  });

  it('leaves a former group that still has two members as it is', async () => {
    const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map((name) => writeDoc('mp-1', `${name}.md`, V1)));
    const former = await links.bindLinkGroup(b.id, c.id);
    await links.bindLinkGroup(b.id, d.id);
    await links.bindLinkGroup(a.id, b.id);
    expect(groupOf(c.id)).toBe(former);
    expect(groupOf(d.id)).toBe(former);
    expect(groupsOfOne()).toEqual([]);
  });

  it('makes no group of an ungrouped link that is bound to itself', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    const before = db.prepare('SELECT * FROM doc_mount_file_links').all();
    expect(await links.bindLinkGroup(a.id, a.id)).toBeNull();
    expect(db.prepare('SELECT * FROM doc_mount_file_links').all()).toEqual(before);
  });

  it('changes nothing of a grouped link that is bound to itself', async () => {
    const [a, b] = await Promise.all(['a', 'b'].map((name) => writeDoc('mp-1', `${name}.md`, V1)));
    const groupId = await links.bindLinkGroup(a.id, b.id);
    db.prepare("UPDATE doc_mount_file_links SET updatedAt = '2026-01-01T00:00:00.000Z'").run();
    const before = db.prepare('SELECT * FROM doc_mount_file_links ORDER BY id').all();
    expect(await links.bindLinkGroup(a.id, a.id)).toBe(groupId);
    expect(db.prepare('SELECT * FROM doc_mount_file_links ORDER BY id').all()).toEqual(before);
  });

  it('keeps a group whose two members are bound again', async () => {
    const [a, b] = await Promise.all(['a', 'b'].map((name) => writeDoc('mp-1', `${name}.md`, V1)));
    const groupId = await links.bindLinkGroup(a.id, b.id);
    expect(await links.bindLinkGroup(b.id, a.id)).toBe(groupId);
    expect([groupOf(a.id), groupOf(b.id)]).toEqual([groupId, groupId]);
  });
});

describe('the text extracted from an upload, when a hard link of it is edited (S9.P4, L184)', () => {
  /** A text file kept as an upload is, with the text and the chunk made from its bytes. */
  async function uploadText(mountPointId: string, relativePath: string, text = V1) {
    const data = Buffer.from(text);
    const { link } = await links.linkBlobContent({
      mountPointId, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
      originalFileName: path.posix.basename(relativePath), originalMimeType: 'text/plain', storedMimeType: 'text/plain',
      sha256: sha(text), data, extractedText: text, extractedTextSha256: sha(text), extractionStatus: 'converted',
    });
    db.prepare(`UPDATE doc_mount_file_links SET extractionError = 'an old complaint' WHERE id = ?`).run(link.id);
    return link;
  }
  const derivedOf = (id: string) => db.prepare(
    'SELECT extractedText, extractedTextSha256, extractionStatus, extractionError FROM doc_mount_file_links WHERE id = ?'
  ).get(id);
  const CLEARED = { extractedText: null, extractedTextSha256: null, extractionStatus: 'none', extractionError: null };

  it.each([['other bytes', V2], ['the same bytes', V1]])('is gone from every name, as from the one written: %s', async (_what, text) => {
    const a = await uploadText('mp-1', 'a.md');
    const b = await uploadText('mp-2', 'b.md');
    await links.bindLinkGroup(a.id, b.id);

    await writeDoc('mp-1', 'a.md', text);

    expect(contentOf(b.id)).toBe(text);
    expect(derivedOf(a.id)).toEqual(CLEARED);
    expect(derivedOf(b.id)).toEqual(CLEARED);
  });

  it('is gone from every member of a large group, in one statement', async () => {
    const a = await uploadText('mp-1', 'a.md');
    const others = [];
    for (let i = 0; i < 200; i += 1) others.push(await uploadText('mp-2', `b-${i}.md`));
    db.prepare(`UPDATE doc_mount_file_links SET linkGroupId = 'large'`).run();
    const prepared = jest.spyOn(db, 'prepare');

    await writeDoc('mp-1', 'a.md', V2);

    const clearing = prepared.mock.calls.filter(([sql]) => /UPDATE[^;]*extractedText = NULL/.test(sql as string));
    prepared.mockRestore();
    expect(clearing).toHaveLength(2); // the writer's own link, and all the others
    expect(others.map((link) => derivedOf(link.id))).toEqual(others.map(() => CLEARED));
  });

  it('stays on a member that is a file on disk, which the write passes over', async () => {
    const a = await uploadText('mp-1', 'a.md');
    const b = await uploadText('mp-1', 'b.md');
    const file = await uploadText('mp-3', 'c.md');
    await links.bindLinkGroup(a.id, b.id);
    await links.bindLinkGroup(a.id, file.id);
    stores({ 'mp-1': 'database', 'mp-3': 'filesystem' });
    await writeDoc('mp-1', 'a.md', V2);
    expect(derivedOf(b.id)).toEqual(CLEARED);
    expect(derivedOf(file.id)).toMatchObject({ extractedText: V1, extractionStatus: 'converted' });
  });

  it('is not the album record of a picture, which is kept nowhere else', async () => {
    const a = await uploadText('mp-1', 'a.md');
    const picture = await uploadText('mp-2', 'kept.svg');
    db.prepare(`UPDATE doc_mount_file_links SET extractedText = 'Kept by Odalys' WHERE id = ?`).run(picture.id);
    await links.bindLinkGroup(a.id, picture.id);
    await writeDoc('mp-1', 'a.md', V2);
    expect(derivedOf(picture.id)).toMatchObject({ extractedText: 'Kept by Odalys', extractionStatus: 'converted' });
  });
});

describe('a group member in a folder-backed store (S9.P2)', () => {
  it.each(['filesystem', 'obsidian'])('is passed over by a write through a member in the database: %s', async (kind) => {
    const written = await writeDoc('mp-1', 'a.md', V1);
    const other = await writeDoc('mp-2', 'b.md', V1);
    const file = await writeDoc('mp-3', 'c.md', V1);
    await links.bindLinkGroup(written.id, other.id);
    await links.bindLinkGroup(written.id, file.id);
    stores({ 'mp-1': 'database', 'mp-2': 'database', 'mp-3': kind });
    const before = linkRow(file.id);

    const { groupSiblings } = await links.linkDocumentContent({
      mountPointId: 'mp-1', relativePath: 'a.md', fileName: 'a.md', folderId: null, fileType: 'markdown',
      content: V2, contentSha256: sha(V2), plainTextLength: V2.length, fileSizeBytes: V2.length,
    });

    expect(groupSiblings.map(sibling => sibling.id)).toEqual([other.id]);
    expect(contentOf(other.id)).toBe(V2);
    expect(linkRow(file.id)).toEqual(before);
    expect(contentOf(file.id)).toBe(V1);
  });
});

describe('taking a link out of its group (clearLinkGroup)', () => {
  it('leaves the link on its content, and a later write forks it', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    const b = await writeDoc('mp-2', 'b.md', V1);
    const c = await writeDoc('mp-3', 'c.md', V1);
    const groupId = await links.bindLinkGroup(a.id, b.id);
    await links.bindLinkGroup(a.id, c.id);

    const result = await links.clearLinkGroup(b.id);
    expect(result).toEqual({ groupId, dissolved: false });
    expect(linkRow(b.id).linkGroupId).toBeNull();
    expect(linkRow(b.id).fileId).toBe(linkRow(a.id).fileId);

    await writeDoc('mp-1', 'a.md', V2);
    expect(contentOf(c.id)).toBe(V2);
    expect(contentOf(b.id)).toBe(V1);
  });

  it('dissolves a group left with one member, and is a no-op on an ungrouped link', async () => {
    const a = await writeDoc('mp-1', 'a.md', V1);
    const b = await writeDoc('mp-2', 'b.md', V1);
    await links.bindLinkGroup(a.id, b.id);

    expect((await links.clearLinkGroup(a.id)).dissolved).toBe(true);
    expect(linkRow(b.id).linkGroupId).toBeNull();
    expect(await links.clearLinkGroup(a.id)).toEqual({ groupId: null, dissolved: false });
  });
});
