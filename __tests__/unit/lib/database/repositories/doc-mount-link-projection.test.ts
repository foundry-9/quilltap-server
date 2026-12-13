/**
 * @jest-environment node
 *
 * The mount index's one joined link + file projection and its one
 * path-equality fragment (Refactor 4.13).
 *
 *   - Every path lookup in the family is `pathEquals` — `COLLATE NOCASE` — and
 *     the query planner answers it from the unique
 *     `(mountPointId, relativePath COLLATE NOCASE)` index. Checked with
 *     `EXPLAIN QUERY PLAN` (not the driver's `explain()`, which the Electron
 *     shell's driver may lack).
 *   - The link, files and blobs/documents repositories return the same joined
 *     row for one link, booleans and the group id included (Bug 15 was a
 *     column missing from one hand-written copy).
 *   - No doc-mount repository spells path equality another way.
 */

import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

import { logger } from '@/lib/logger';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { LINK_NOCASE_INDEX } from '@/lib/database/repositories/mount-index-case-repair';
import {
  LINK_FILE_COLUMNS,
  LINK_FILE_FROM,
  pathEquals,
} from '@/lib/database/repositories/doc-mount-link-projection';

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');

let db: any;
let links: DocMountFileLinksRepository;

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

function plan(sql: string, ...params: unknown[]): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>)
    .map(r => r.detail)
    .join('\n');
}

describe('pathEquals', () => {
  it('is the COLLATE NOCASE form', () => {
    expect(pathEquals('l.relativePath')).toBe('l.relativePath = ? COLLATE NOCASE');
  });

  it.each([
    ['the joined lookup', `SELECT ${LINK_FILE_COLUMNS} ${LINK_FILE_FROM} WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`],
    ['the upsert probe', `SELECT id FROM doc_mount_file_links WHERE mountPointId = ? AND ${pathEquals('relativePath')}`],
    ['the blob view', `SELECT b.id FROM doc_mount_file_links l JOIN doc_mount_blobs b ON b.fileId = l.fileId WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`],
    ['the document view', `SELECT d.id FROM doc_mount_file_links l JOIN doc_mount_documents d ON d.fileId = l.fileId JOIN doc_mount_files f ON f.id = l.fileId WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`],
  ])('%s is served by the NOCASE unique index on both columns', (_name, sql) => {
    const detail = plan(sql, 'mp', 'Notes/a.md');
    expect(detail).toContain(LINK_NOCASE_INDEX);
    expect(detail).toMatch(/mountPointId=\? AND relativePath=\?/);
  });

  it('the LOWER() spelling it replaced cannot seek on the path', () => {
    const detail = plan(
      'SELECT id FROM doc_mount_file_links WHERE mountPointId = ? AND LOWER(relativePath) = LOWER(?)',
      'mp', 'Notes/a.md',
    );
    expect(detail).not.toMatch(/relativePath=\?/);
  });
});

describe('one joined row', () => {
  it('the link and files repositories answer the same row for one path', async () => {
    const content = '---\ncharacter_write: "false"\n---\n# Locked';
    const { link } = await links.linkDocumentContent({
      mountPointId: 'mp-1',
      relativePath: 'Notes/Locked.md',
      fileName: 'Locked.md',
      folderId: null,
      fileType: 'markdown',
      content,
      contentSha256: sha(content),
      plainTextLength: content.length,
      fileSizeBytes: Buffer.byteLength(content),
    });

    const viaLinks = await links.findByMountPointAndPath('mp-1', 'notes/locked.md');
    const viaFiles = await new DocMountFilesRepository().findByMountPointAndPath('mp-1', 'NOTES/LOCKED.MD');

    expect(viaLinks).toEqual(viaFiles);
    expect(viaLinks).toMatchObject({
      id: link.id,
      allowCharacterWrite: false,
      allowEmbed: true,
      linkGroupId: null,
      fileType: 'markdown',
      source: 'database',
    });
    const [browser] = await links.listForBrowser('mp-1');
    const { extractedText: _text, ...withoutText } = viaLinks!;
    expect(browser).toEqual({ ...withoutText, linkCount: 1, meta: null });
  });
});

describe('the browser listing carries each link\'s meta (refactor 4.17 Phase 8)', () => {
  async function doc(relativePath: string, content: string) {
    const fileName = relativePath.split('/').pop()!;
    const { link } = await links.linkDocumentContent({
      mountPointId: 'mp-1',
      relativePath,
      fileName,
      folderId: null,
      fileType: 'markdown',
      content,
      contentSha256: sha(content),
      plainTextLength: content.length,
      fileSizeBytes: Buffer.byteLength(content),
    });
    return link;
  }

  it('joins the meta summary in the listing, and null for a link with none', async () => {
    const tagged = await doc('Pictures/a.md', 'a');
    const plain = await doc('Notes/b.md', 'b');
    const tag = '11111111-1111-4111-8111-111111111111';
    await new DocMountLinkMetaRepository().upsertLinkMeta(tagged.id, {
      meta: {
        category: 'IMAGE',
        source: 'GENERATED',
        width: 512,
        height: 768,
        generationPrompt: 'not carried by the listing',
        generationKey: 'cache-key',
        generationModeration: 'uncensored-profile',
        tags: [tag],
      },
    });

    const listed = new Map((await links.listForBrowser('mp-1')).map(entry => [entry.id, entry]));
    expect(listed.get(tagged.id)?.meta).toEqual({
      category: 'IMAGE',
      source: 'GENERATED',
      width: 512,
      height: 768,
      generationModeration: 'uncensored-profile',
      tags: [tag],
      isAvatarRoll: true,
    });
    expect(listed.get(plain.id)?.meta).toBeNull();
  });

  it('lists every row with no meta when the meta table is not made yet', async () => {
    const only = await doc('Notes/c.md', 'c');
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'doc_mount_link_meta'`).get()).toBeUndefined();
    const [entry] = await links.listForBrowser('mp-1');
    expect(entry.id).toBe(only.id);
    expect(entry.meta).toBeNull();
  });
});

describe('findBySha256: every link to some content, in any store (the content lookup, #659)', () => {
  async function doc(mountPointId: string, relativePath: string, content: string) {
    const { link } = await links.linkDocumentContent({
      mountPointId,
      relativePath,
      fileName: relativePath.split('/').pop()!,
      folderId: null,
      fileType: 'markdown',
      content,
      contentSha256: sha(content),
      plainTextLength: content.length,
      fileSizeBytes: Buffer.byteLength(content),
    });
    return link;
  }

  it('answers each link holding the content, in every store, and nothing for other content', async () => {
    const first = await doc('mp-uploads', 'chat/a.md', 'same bytes');
    const second = await doc('mp-project', 'Notes/a-copy.md', 'same bytes');
    await doc('mp-uploads', 'chat/other.md', 'other bytes');

    const found = await links.findBySha256(sha('same bytes'));
    // Both written in the same millisecond, so their order is the id tie-break.
    expect(found).toHaveLength(2);
    expect(found.map(l => [l.id, l.mountPointId, l.sha256])).toEqual(expect.arrayContaining([
      [first.id, 'mp-uploads', sha('same bytes')],
      [second.id, 'mp-project', sha('same bytes')],
    ]));
    expect(await links.findBySha256(sha('never stored'))).toEqual([]);
    expect(await links.findBySha256('')).toEqual([]);
  });
});

describe('one spelling of path equality', () => {
  const REPOS = [
    'doc-mount-file-links.repository.ts',
    'doc-mount-files.repository.ts',
    'doc-mount-blobs.repository.ts',
    'doc-mount-documents.repository.ts',
  ].map(f => path.join(process.cwd(), 'lib', 'database', 'repositories', f));

  it('no doc-mount repository compares paths with LOWER() = LOWER() or a bare COLLATE NOCASE', () => {
    const offenders: string[] = [];
    for (const file of REPOS) {
      const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      if (/LOWER\([^)]*\)\s*=\s*LOWER\(/i.test(text)) offenders.push(`${path.basename(file)}: LOWER() = LOWER()`);
      if (/COLLATE NOCASE/i.test(text)) offenders.push(`${path.basename(file)}: COLLATE NOCASE outside pathEquals`);
    }
    expect(offenders).toEqual([]);
  });
});
