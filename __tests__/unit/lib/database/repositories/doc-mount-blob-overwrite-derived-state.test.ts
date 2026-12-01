/**
 * @jest-environment node
 *
 * `linkBlobContent` over an existing path: when the bytes change, what was
 * derived from the old bytes goes with them.
 *
 * A blob whose path the extraction pipeline reads text out of (a PDF, a DOCX,
 * a native-text upload stored as a blob: `isExtractableBlobPath`) carries that
 * text on its link, with the conversion state and the chunks built from it.
 * Re-pointing the link at different bytes without retiring them left reads and
 * search answering from the previous revision. `linkDocumentContent` already
 * retired them on its update branch; this is the blob writer's half.
 *
 * What is NOT derived from the bytes stays, as bug 155 established: the
 * caption (`description`) on every blob, and on a blob the pipeline extracts
 * nothing from (an image) the text its link carries too — that is the
 * kept-image record, written by its own tools, not re-derivable from pixels.
 *
 * Real SQLite, on the tables the repositories mint from their Zod schemas.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// ── Load the real native SQLite driver (not the jest mock alias) ──────────────
function loadDriver() {
  const repoRoot = process.cwd();
  const candidates = [
    () => require(path.join(repoRoot, 'node_modules', 'better-sqlite3')),
    () => require(path.join(repoRoot, 'packages', 'quilltap', 'node_modules', 'better-sqlite3-multiple-ciphers')),
    () => require('better-sqlite3-multiple-ciphers'),
  ];
  for (const candidate of candidates) {
    try {
      const Driver = candidate();
      const probe = new Driver(':memory:');
      const isReal = probe.prepare('SELECT 1').readonly === true;
      probe.close();
      if (isReal) return Driver;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('doc-mount-blob-overwrite-derived-state.test: no real SQLite binding available');
}
const Database = loadDriver();

const shaOf = (s: Buffer | string) =>
  createHash('sha256').update(typeof s === 'string' ? Buffer.from(s, 'utf-8') : s).digest('hex');

const MP_1 = randomUUID();
const MP_2 = randomUUID();
const PDF_V1 = Buffer.from('%PDF-1.7 the first revision of the harbour survey');
const PDF_V2 = Buffer.from('%PDF-1.7 the second revision, with the customs house');
const TEXT_V1 = 'The first revision mentions a lighthouse.';
const TEXT_V2 = 'The second revision mentions a customs house instead.';
const CAPTION = 'The harbour survey, as filed with the port authority.';

let db: any;
let links: DocMountFileLinksRepository;

async function writeBlob(
  mountPointId: string,
  relativePath: string,
  data: Buffer,
  extra: Record<string, unknown> = {},
) {
  const { link } = await links.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: relativePath.endsWith('.pdf') ? 'pdf' : 'blob',
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream',
    sha256: shaOf(data),
    data,
    normalizeImages: false,
    ...extra,
  });
  return link;
}

/** An upload as the pipeline leaves it: text extracted, converted, chunked. */
async function writeExtracted(mountPointId: string, relativePath: string, data: Buffer, text: string) {
  const link = await writeBlob(mountPointId, relativePath, data, {
    description: CAPTION,
    extractedText: text,
    extractedTextSha256: shaOf(text),
    extractionStatus: 'converted',
  });
  db.prepare(
    `UPDATE doc_mount_file_links
        SET conversionStatus = 'converted', conversionError = NULL, plainTextLength = ?
      WHERE id = ?`
  ).run(text.length, link.id);
  seedChunks(link.id, mountPointId, text);
  return link;
}

function seedChunks(linkId: string, mountPointId: string, content: string, count = 2) {
  const now = new Date().toISOString();
  for (let i = 0; i < count; i++) {
    db.prepare(
      `INSERT INTO doc_mount_chunks (id, linkId, mountPointId, chunkIndex, content, tokenCount, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, 12, ?, ?)`
    ).run(randomUUID(), linkId, mountPointId, i, content, now, now);
  }
  db.prepare('UPDATE doc_mount_file_links SET chunkCount = ? WHERE id = ?').run(count, linkId);
}

function linkRow(linkId: string) {
  return db.prepare(
    `SELECT fileId, description, descriptionUpdatedAt,
            extractedText, extractedTextSha256, extractionStatus, extractionError,
            conversionStatus, conversionError, plainTextLength, chunkCount
       FROM doc_mount_file_links WHERE id = ?`
  ).get(linkId) as Record<string, any>;
}

const chunkCount = (linkId: string): number =>
  (db.prepare('SELECT COUNT(*) AS c FROM doc_mount_chunks WHERE linkId = ?').get(linkId) as { c: number }).c;

const RETIRED = {
  extractedText: null,
  extractedTextSha256: null,
  extractionStatus: 'none',
  extractionError: null,
  conversionError: null,
  plainTextLength: null,
  chunkCount: 0,
};

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await new DocMountChunksRepository().findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');
  jest.mocked(invalidateMountPoint).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('overwriting an upload the pipeline extracts text from', () => {
  it('retires the text, the conversion state and the chunks built from the old bytes', async () => {
    const link = await writeExtracted(MP_1, 'reports/survey.pdf', PDF_V1, TEXT_V1);
    const before = linkRow(link.id);
    expect(before).toMatchObject({ extractedText: TEXT_V1, extractionStatus: 'converted', conversionStatus: 'converted', chunkCount: 2 });
    jest.mocked(invalidateMountPoint).mockClear();

    // A byte-preserving writer: it says nothing about the text.
    await writeBlob(MP_1, 'reports/survey.pdf', PDF_V2);

    const after = linkRow(link.id);
    expect(after.fileId).not.toBe(before.fileId);
    expect(after).toMatchObject(RETIRED);
    // A PDF's default: waiting for the conversion pass.
    expect(after.conversionStatus).toBe('pending');
    expect(chunkCount(link.id)).toBe(0);
    expect(jest.mocked(invalidateMountPoint).mock.calls).toEqual([[MP_1]]);
  });

  it('keeps the caption, which was never derived from the bytes', async () => {
    const link = await writeExtracted(MP_1, 'reports/survey.pdf', PDF_V1, TEXT_V1);
    const before = linkRow(link.id);

    await writeBlob(MP_1, 'reports/survey.pdf', PDF_V2);

    const after = linkRow(link.id);
    expect(after.description).toBe(CAPTION);
    expect(after.descriptionUpdatedAt).toBe(before.descriptionUpdatedAt);
  });

  it('does the same for a native-text upload stored as a blob', async () => {
    const link = await writeExtracted(MP_1, 'notes/ledger.md', Buffer.from(TEXT_V1), TEXT_V1);

    await writeBlob(MP_1, 'notes/ledger.md', Buffer.from(TEXT_V2));

    const after = linkRow(link.id);
    expect(after).toMatchObject(RETIRED);
    // A plain blob's default: nothing for the conversion pass to do.
    expect(after.conversionStatus).toBe('skipped');
    expect(chunkCount(link.id)).toBe(0);
  });

  it('takes the caller\'s extracted text as given when the caller supplies it', async () => {
    const link = await writeExtracted(MP_1, 'reports/survey.pdf', PDF_V1, TEXT_V1);

    await writeBlob(MP_1, 'reports/survey.pdf', PDF_V2, {
      extractedText: TEXT_V2,
      extractedTextSha256: shaOf(TEXT_V2),
      extractionStatus: 'converted',
    });

    expect(linkRow(link.id)).toMatchObject({
      extractedText: TEXT_V2,
      extractedTextSha256: shaOf(TEXT_V2),
      extractionStatus: 'converted',
    });
  });

  it('retires nothing when the same bytes are written again', async () => {
    const link = await writeExtracted(MP_1, 'reports/survey.pdf', PDF_V1, TEXT_V1);
    jest.mocked(invalidateMountPoint).mockClear();

    await writeBlob(MP_1, 'reports/survey.pdf', PDF_V1);

    expect(linkRow(link.id)).toMatchObject({
      extractedText: TEXT_V1,
      extractionStatus: 'converted',
      conversionStatus: 'converted',
      plainTextLength: TEXT_V1.length,
      chunkCount: 2,
    });
    expect(chunkCount(link.id)).toBe(2);
    expect(invalidateMountPoint).not.toHaveBeenCalled();
  });

  it('retires a hard-link sibling\'s derived state too, in whichever store it lives', async () => {
    const a = await writeExtracted(MP_1, 'reports/survey.pdf', PDF_V1, TEXT_V1);
    const b = await writeExtracted(MP_2, 'archive/survey-copy.pdf', PDF_V1, TEXT_V1);
    await links.bindLinkGroup(a.id, b.id);
    jest.mocked(invalidateMountPoint).mockClear();

    await writeBlob(MP_1, 'reports/survey.pdf', PDF_V2);

    const sibling = linkRow(b.id);
    expect(sibling.fileId).toBe(linkRow(a.id).fileId);
    expect(sibling).toMatchObject(RETIRED);
    expect(sibling.conversionStatus).toBe('pending');
    expect(sibling.description).toBe(CAPTION);
    expect(chunkCount(b.id)).toBe(0);
    const invalidated = jest.mocked(invalidateMountPoint).mock.calls.map(c => c[0]).sort();
    expect(invalidated).toEqual([MP_1, MP_2].sort());
  });
});

describe('overwriting a blob the pipeline extracts nothing from', () => {
  it('keeps the text its link carries and the chunks built from it (bug 155)', async () => {
    const RECORD = '---\ntags: [harbour]\n---\nA hand-drawn map of the harbour at dusk.';
    const link = await writeBlob(MP_1, 'photos/harbour.png', Buffer.from('first image bytes'), {
      description: 'A hand-drawn map of the harbour at dusk.',
      extractedText: RECORD,
      extractedTextSha256: shaOf(RECORD),
      extractionStatus: 'converted',
    });
    seedChunks(link.id, MP_1, RECORD);
    const before = linkRow(link.id);

    await writeBlob(MP_1, 'photos/harbour.png', Buffer.from('a re-encoded copy of the image'));

    const after = linkRow(link.id);
    expect(after.fileId).not.toBe(before.fileId);
    expect(after).toMatchObject({
      description: before.description,
      extractedText: RECORD,
      extractedTextSha256: shaOf(RECORD),
      extractionStatus: 'converted',
      chunkCount: 2,
    });
    expect(chunkCount(link.id)).toBe(2);
  });
});
