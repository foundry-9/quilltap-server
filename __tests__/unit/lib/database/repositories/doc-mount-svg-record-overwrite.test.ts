/**
 * Text written over an `.svg` kept in a photo album (#952).
 *
 * An album keeps who saved a picture, its tags and its scene in the link's
 * `extractedText` and nowhere else. An `.svg` is the one picture that is also
 * a text file, so the editor can write it as a document, and a document write
 * cleared that column. Such a file now stays a picture and takes the new
 * bytes; its record, caption and chunks stay with it, also through the
 * re-index that follows every write (#953).
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas.
 */

import path from 'path';
import { randomUUID } from 'crypto';

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/doc-edit', () => ({ ...jest.requireActual('@/lib/doc-edit'), resolveDocEditPath: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianWriteAnnouncement: jest.fn(async () => null),
  postLibrarianCopyAnnouncement: jest.fn(async () => null),
  contentHiddenFromCharacters: () => false,
  documentHiddenFromCharacters: async () => false,
}));

import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as locatedRepositories } from '@/lib/repositories/locator';
import { sha256OfString } from '@/lib/utils/sha256';
import { readDatabaseBlobForDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { DocumentKeptAsPictureError, readDocumentForEdit } from '@/lib/documents/core';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { postLibrarianWriteAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { chunkAndInsertExtractedText } from '@/lib/photos/chunk-extracted-text';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const VAULT = randomUUID();
const OTHER = randomUUID();
const ALBUM_PATH = 'photos/harbor-chart.svg';
const SVG_1 = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
const SVG_2 = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="9"/></svg>';
const RECORD = '---\ntags: [harbor]\nlinkedByName: Rosalind\n---\n\nA chart of the harbor at dusk.\n';
const CAPTION = 'The harbor, as charted.';

let db: any;
let links: DocMountFileLinksRepository;
let repos: any;

async function putBlob(mountPointId: string, relativePath: string, text: string, record: string | null) {
  const { link } = await links.linkBlobContent({
    mountPointId, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
    originalFileName: 'chart.svg', originalMimeType: 'image/svg+xml', storedMimeType: 'image/svg+xml',
    sha256: sha256OfString(text), data: Buffer.from(text), description: CAPTION,
    lastModified: '2026-05-01T10:00:00.000Z',
    ...(record ? { extractedText: record, extractedTextSha256: sha256OfString(record), extractionStatus: 'converted' as const } : {}),
  });
  if (record) {
    // As the album save indexes it.
    await chunkAndInsertExtractedText({ linkId: link.id, mountPointId, relativePath, extractedText: record, repos });
  }
  return link;
}

const documentInput = (relativePath: string, content: string) => ({
  mountPointId: VAULT, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
  fileType: 'txt' as const, content, contentSha256: sha256OfString(content),
  plainTextLength: content.length, fileSizeBytes: Buffer.byteLength(content),
});

const row = (linkId: string) => db.prepare(
  `SELECT l.relativePath, l.description, l.extractedText, l.extractionStatus, l.chunkCount, l.lastModified,
          l.originalFileName, f.fileType, f.sha256,
          (SELECT CAST(b.data AS TEXT) FROM doc_mount_blobs b WHERE b.fileId = l.fileId) AS bytes,
          (SELECT d.content FROM doc_mount_documents d WHERE d.fileId = l.fileId) AS document,
          (SELECT GROUP_CONCAT(c.content) FROM doc_mount_chunks c WHERE c.linkId = l.id) AS chunks
     FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId WHERE l.id = ?`,
).get(linkId);

beforeEach(async () => {
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  links = new DocMountFileLinksRepository();
  repos = {
    docMountFileLinks: links,
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    chats: { findById: async () => null },
    characters: { findByStorePointerRaw: async () => null },
    docMountPoints: {
      findById: async (id: string) => ({
        id, name: 'Vault', mountType: 'database', enabled: true, conversionStatus: 'idle',
        includePatterns: [], excludePatterns: [],
      }),
      refreshStats: async () => undefined,
    },
  };
  jest.mocked(getRepositories).mockReturnValue(repos);
  jest.mocked(locatedRepositories).mockReturnValue(repos);
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await links.findByMountPointId('seed');
});

afterEach(() => {
  db.close();
  delete (globalThis as any).__quilltapMountIndexDatabase;
  delete (globalThis as any).__quilltapMountIndexDegraded;
});

describe('text written over an SVG with an album record', () => {
  it('changes the drawing and keeps the record, caption, chunks and link', async () => {
    const link = await putBlob(VAULT, ALBUM_PATH, SVG_1, RECORD);
    const before = row(link.id);
    expect(before.chunks).toContain('A chart of the harbor at dusk.');

    const read = await readDatabaseBlobForDocument(VAULT, ALBUM_PATH);
    const { mtime } = await writeDatabaseDocument(VAULT, ALBUM_PATH, SVG_2, read!.mtime);

    expect(row(link.id)).toMatchObject({
      fileType: 'blob', bytes: SVG_2, document: null, sha256: sha256OfString(SVG_2),
      extractedText: RECORD, extractionStatus: 'converted', description: CAPTION,
      originalFileName: 'chart.svg', chunks: before.chunks, chunkCount: before.chunkCount,
    });
    // Read back as the editor reads it, at the mtime the save returned, so the
    // next save is not taken for somebody else's.
    expect(await readDatabaseBlobForDocument(VAULT, ALBUM_PATH)).toMatchObject({ content: SVG_2, mtime, source: 'blob-bytes' });
    await writeDatabaseDocument(VAULT, ALBUM_PATH, SVG_1, mtime);
    expect(row(link.id)).toMatchObject({ bytes: SVG_1, extractedText: RECORD });
    // The bytes each write left behind are collected.
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_files').get().n).toBe(1);
  });

  it('writes nothing with a stale mtime, or create-only', async () => {
    const link = await putBlob(VAULT, ALBUM_PATH, SVG_1, RECORD);
    const before = row(link.id);
    const input = documentInput(ALBUM_PATH, SVG_2);

    expect(await links.linkDocumentContent({ ...input, expectedMtime: 1 })).toEqual({
      mtimeConflict: true, currentMtime: new Date(before.lastModified).getTime(),
    });
    expect(await links.linkDocumentContent({ ...input, createOnly: true })).toEqual({ pathTaken: true });

    expect(row(link.id)).toEqual(before);
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_files').get().n).toBe(1);
  });

  it('keeps the record of a hard link beside the one written', async () => {
    const plain = await putBlob(VAULT, 'art/chart.svg', SVG_1, null);
    const kept = await putBlob(OTHER, ALBUM_PATH, SVG_1, RECORD);
    await links.bindLinkGroup(kept.id, plain.id);

    await links.linkDocumentContent(documentInput('art/chart.svg', SVG_2));

    expect(row(plain.id)).toMatchObject({ bytes: SVG_2, fileType: 'blob' });
    expect(row(kept.id)).toMatchObject({ bytes: SVG_2, extractedText: RECORD, chunks: expect.stringContaining('harbor') });
  });
});

describe('text written over a blob with no record', () => {
  it('makes an SVG a document', async () => {
    const link = await putBlob(VAULT, 'art/chart.svg', SVG_1, null);
    await links.linkDocumentContent(documentInput('art/chart.svg', SVG_2));
    expect(row(link.id)).toMatchObject({ fileType: 'txt', document: SVG_2, bytes: null, description: CAPTION });
  });

  it('still clears the text derived from an uploaded Markdown file', async () => {
    const link = await putBlob(VAULT, 'notes/ledger.md', 'old text', 'old text');
    await links.linkDocumentContent({ ...documentInput('notes/ledger.md', 'new text'), fileType: 'markdown' });
    expect(row(link.id)).toMatchObject({ document: 'new text', extractedText: null, extractionStatus: 'none', chunkCount: 0 });
  });
});

it('a forced re-index keeps the chunks of a kept SVG', async () => {
  const link = await putBlob(VAULT, ALBUM_PATH, SVG_1, RECORD);
  const before = row(link.id);
  expect(before.chunks).toContain('A chart of the harbor at dusk.');
  await reindexLinks(await repos.docMountPoints.findById(VAULT), { force: true });
  expect(row(link.id)).toEqual(before);
});

describe('an SVG too large to be a document, kept with a record (#1006)', () => {
  const BIG = `<svg xmlns="http://www.w3.org/2000/svg"><desc>${'x'.repeat(1_100_000)}</desc></svg>`;
  const REFUSAL = /kept as a picture/;
  const resolved = (relativePath: string) => ({
    absolutePath: '', scope: 'document_store', mountType: 'database', basePath: '', relativePath,
    ...(relativePath.startsWith('photos') ? { mountPointId: VAULT, mountPointName: 'Vault' } : { mountPointId: OTHER, mountPointName: 'Shelf' }),
  }) as never;
  const tool = (name: string, args: Record<string, unknown> = {}) =>
    executeDocEditTool(name, { mount_point: 'Vault', path: ALBUM_PATH, ...args }, { chatId: 'chat-1', userId: 'user-1' } as never);

  beforeEach(() => {
    jest.mocked(postLibrarianWriteAnnouncement).mockClear();
    jest.mocked(resolveDocEditPath).mockImplementation(async (_scope, relativePath) => resolved(relativePath));
  });

  it.each([
    ['whose bytes the album save stored', false],
    ['whose bytes were already stored at another path', true],
  ])('refuses every edit of one %s, for the same reason', async (_what, storedBefore) => {
    if (storedBefore) await putBlob(OTHER, 'uploads/chart.svg', BIG, null);
    const link = await putBlob(VAULT, ALBUM_PATH, BIG, RECORD);
    const before = row(link.id);

    expect(await readDatabaseBlobForDocument(VAULT, ALBUM_PATH)).toMatchObject({
      source: 'blob-text', content: RECORD, mtime: new Date(before.lastModified).getTime(),
    });
    await expect(readDocumentForEdit(resolved(ALBUM_PATH))).rejects.toThrow(DocumentKeptAsPictureError);
    for (const res of [
      await tool('doc_str_replace', { find: 'dusk', replace: 'dawn' }),
      await tool('doc_insert_text', { position: { at: 'end' }, content: 'More.' }),
      await tool('doc_write_file', { content: RECORD.replace('dusk', 'dawn') }),
    ]) {
      expect(res).toMatchObject({ success: false, error: expect.stringMatching(REFUSAL) });
      expect(res.error).not.toMatch(/mtime|modified/);
    }

    expect(row(link.id)).toEqual(before);
    expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
  });

  it('is read as a record that says it is one, and is not copied as text', async () => {
    await putBlob(VAULT, ALBUM_PATH, BIG, RECORD);
    const read = await tool('doc_read_file');
    expect(read).toMatchObject({ success: true, result: { content: RECORD, derivedFromBlob: true, mimeType: 'image/svg+xml' } });
    expect(read.formattedText).toMatch(/kept as a picture.*not its SVG code/);

    const copied = await tool('doc_copy_file', {
      source_mount_point: 'Vault', source_path: ALBUM_PATH, dest_mount_point: 'Shelf', dest_path: 'art/copy.svg',
    });
    expect(copied).toMatchObject({ success: false, error: expect.stringMatching(REFUSAL) });
    expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get().n).toBe(1);
  });

  it('is replaced by new SVG code, and keeps its record', async () => {
    const link = await putBlob(VAULT, ALBUM_PATH, BIG, RECORD);
    expect(await tool('doc_write_file', { content: SVG_2 })).toMatchObject({ success: true });
    expect(row(link.id)).toMatchObject({ bytes: SVG_2, extractedText: RECORD, fileType: 'blob' });
    const { change } = jest.mocked(postLibrarianWriteAnnouncement).mock.calls[0][0];
    expect(change).toMatchObject({ kind: 'edited', diff: expect.not.stringContaining('A chart of the harbor') });

    // Small enough to be edited as text from now on.
    expect(await tool('doc_str_replace', { find: 'width="9"', replace: 'width="8"' })).toMatchObject({ success: true });
    expect(row(link.id)).toMatchObject({ bytes: SVG_2.replace('"9"', '"8"'), extractedText: RECORD });
  });

  describe('or with no record or automatic description, so that the document read finds nothing', () => {
    let link: { id: string };
    beforeEach(async () => { link = await putBlob(VAULT, ALBUM_PATH, BIG, null); });
    const clearCaption = () =>
      db.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('', link.id);

    it('is read as its typed caption, labeled as the description (#1096)', async () => {
      const read = await tool('doc_read_file');
      expect(read).toMatchObject({
        success: true,
        result: {
          content: CAPTION, derivedFromBlob: true, mimeType: 'image/svg+xml',
          mtime: Date.parse('2026-05-01T10:00:00.000Z'),
        },
      });
      expect(read.formattedText).toMatch(/kept as a picture.*the picture's description, not its SVG code/);
      expect(read.formattedText).toContain(CAPTION);
      expect(read.formattedText).toContain(`${Buffer.byteLength(BIG)} original bytes`);
      expect(read.formattedText).not.toMatch(/ENOENT|not found/i);
    });

    it('is said to exist and to have no text when it has no caption either (#1096)', async () => {
      clearCaption();
      const read = await tool('doc_read_file');
      expect(read).toMatchObject({ success: false, error: expect.stringMatching(/exists.*kept as a picture.*no text to read/) });
      expect(read.error).not.toMatch(/ENOENT|not found/i);
    });

    it.each([['with a caption', true], ['without one', false]])(
      'is not edited or copied as text, %s, and the reason given is the picture (#1096)', async (_what, captioned) => {
        if (!captioned) clearCaption();
        const before = row(link.id);
        const edits = [
          await tool('doc_str_replace', { find: 'harbor', replace: 'port' }),
          await tool('doc_insert_text', { position: { at: 'end' }, content: 'More.' }),
        ];
        const copied = await tool('doc_copy_file', {
          source_mount_point: 'Vault', source_path: ALBUM_PATH, dest_mount_point: 'Shelf', dest_path: 'art/copy.svg',
        });
        for (const res of [...edits, copied]) {
          expect(res).toMatchObject({ success: false, error: expect.stringMatching(REFUSAL) });
          expect(res.error).not.toMatch(/ENOENT|not found/i);
        }
        for (const res of edits) {
          expect(/The text shown for it/.test(res.error!)).toBe(captioned);
        }
        expect(row(link.id)).toEqual(before);
        expect(db.prepare('SELECT COUNT(*) AS n FROM doc_mount_file_links').get().n).toBe(1);
      });

    it('is still not found by a character who may not read it (#1096)', async () => {
      db.prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 0 WHERE id = ?').run(link.id);
      for (const res of [
        await tool('doc_read_file'),
        await tool('doc_str_replace', { find: 'harbor', replace: 'port' }),
        await tool('doc_copy_file', {
          source_mount_point: 'Vault', source_path: ALBUM_PATH, dest_mount_point: 'Shelf', dest_path: 'art/copy.svg',
        }),
      ]) {
        expect(res).toMatchObject({ success: false, error: expect.stringContaining('not found') });
        expect(res.error).not.toMatch(REFUSAL);
      }
    });

    it.each([['no expected_mtime', {}], ['an expected_mtime', { expected_mtime: Date.parse('2026-05-01T10:00:00.000Z') }]])(
      'is not replaced by text that is not SVG code, with %s', async (_what, extra) => {
        const before = row(link.id);
        const res = await tool('doc_write_file', { content: 'A chart of the harbor.', ...extra });
        expect(res).toMatchObject({ success: false, error: expect.stringMatching(REFUSAL) });
        expect(res.error).not.toMatch(/record or description/);
        expect(row(link.id)).toEqual(before);
        expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
      });

    it('is replaced by new SVG code, as an edit made against the picture it found', async () => {
      const write = jest.spyOn(links, 'linkDocumentContent');
      expect(await tool('doc_write_file', { content: SVG_2 })).toMatchObject({ success: true });
      expect(write.mock.calls[0][0]).toMatchObject({ expectedMtime: Date.parse('2026-05-01T10:00:00.000Z'), mergeBase: null });
      expect(row(link.id)).toMatchObject({ document: SVG_2, description: CAPTION });
      expect(jest.mocked(postLibrarianWriteAnnouncement).mock.calls[0][0].change.kind).toBe('edited');
    });

    it('is left alone when it changed after the tool looked at it', async () => {
      const real = links.linkDocumentContent.bind(links) as (input: unknown) => Promise<never>;
      jest.spyOn(links, 'linkDocumentContent').mockImplementation(async (input: unknown) => {
        db.prepare('UPDATE doc_mount_file_links SET lastModified = ? WHERE id = ?').run('2026-05-02T10:00:00.000Z', link.id);
        return real(input);
      });
      expect(await tool('doc_write_file', { content: SVG_2 })).toMatchObject({
        success: false, error: expect.stringContaining('modified by another process'),
      });
      expect(row(link.id)).toMatchObject({ bytes: BIG, document: null });
      expect(postLibrarianWriteAnnouncement).not.toHaveBeenCalled();
    });
  });

  it('a path with nothing at it is still not found (#1096)', async () => {
    const nothing = 'photos/nothing.svg';
    for (const res of [
      await tool('doc_read_file', { path: nothing }),
      await tool('doc_str_replace', { path: nothing, find: 'a', replace: 'b' }),
      await tool('doc_copy_file', {
        source_mount_point: 'Vault', source_path: nothing, dest_mount_point: 'Shelf', dest_path: 'art/copy.svg',
      }),
    ]) {
      expect(res).toMatchObject({ success: false, error: expect.stringContaining('not found') });
      expect(res.error).not.toMatch(REFUSAL);
    }
  });

  it('a new SVG file is still a creation', async () => {
    expect(await tool('doc_write_file', { path: 'photos/new-chart.svg', content: SVG_2 })).toMatchObject({ success: true });
    expect(jest.mocked(postLibrarianWriteAnnouncement).mock.calls[0][0].change.kind).toBe('created');
  });
});
