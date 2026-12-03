/**
 * @jest-environment node
 *
 * Indexing a folder-backed store (#400), against real SQLite and a real
 * directory. Four ways the folder path parted from the database path:
 *
 *   - its Markdown was chunked after the `#` marks were stripped, so no chunk
 *     ever had a heading context;
 *   - `*.pdf` did not take `Report.PDF`;
 *   - a `.json` a tool wrote was chunked by the re-chunk after the write, which
 *     ignored the store's patterns, and then dropped by the next scan, which
 *     did not;
 *   - two indexers of one file could interleave their delete and insert and
 *     leave both sets of chunks.
 */

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { randomUUID } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: jest.fn(),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

// A real PDF parse is not what these tests are about.
jest.mock('@/lib/mount-index/converters/pdf-converter', () => ({
  convertPdfBufferToText: jest.fn(async () => 'The quarterly report, extracted.'),
}));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import {
  indexedFileType,
  matchesPattern,
  processMountFile,
  scanMountPoint,
} from '@/lib/mount-index/scanner';
import { reindexSingleFile } from '@/lib/doc-edit/reindex-file';
import { chunkDocument } from '@/lib/mount-index/chunker';
import { DocMountPointSchema, type DocMountPoint } from '@/lib/schemas/mount-index.types';

const MP = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;
let chunks: DocMountChunksRepository;
let root: string;
let mountPoint: DocMountPoint;

/** A folder store with the schema's own default patterns unless told otherwise. */
function folderStore(overrides: Partial<DocMountPoint> = {}): DocMountPoint {
  const defaults = DocMountPointSchema.shape.includePatterns.parse(undefined);
  const excludes = DocMountPointSchema.shape.excludePatterns.parse(undefined);
  return {
    id: MP,
    name: 'Notes',
    basePath: root,
    mountType: 'filesystem',
    storeType: 'documents',
    includePatterns: defaults,
    excludePatterns: excludes,
    enabled: true,
    scanStatus: 'idle',
    conversionStatus: 'idle',
    ...overrides,
  } as DocMountPoint;
}

async function put(relativePath: string, content: string | Buffer): Promise<string> {
  const abs = path.join(root, relativePath);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content);
  return abs;
}

const linkAt = (relativePath: string) =>
  db.prepare('SELECT id, chunkCount FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?')
    .get(MP, relativePath) as { id: string; chunkCount: number } | undefined;

const chunkRows = (linkId: string) =>
  db.prepare('SELECT chunkIndex, content, headingContext FROM doc_mount_chunks WHERE linkId = ? ORDER BY chunkIndex')
    .all(linkId) as Array<{ chunkIndex: number; content: string; headingContext: string | null }>;

/** About `n` characters of prose, in sentences, so the chunker can split it. */
function prose(word: string, n: number): string {
  const sentence = `The ${word} goes on in its usual way, as these things do. `;
  return sentence.repeat(Math.ceil(n / sentence.length)).trim();
}

/** A note long enough for two chunks, one section in each. */
const SECTIONED = [
  '---',
  'tags: [lore]',
  '---',
  '',
  '# The Harbour Ledger',
  '',
  '## Arrivals',
  '',
  prose('tide', 3000),
  '',
  '## Departures',
  '',
  prose('fog', 3000),
  '',
].join('\n');

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  jest.spyOn(logger, 'error').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const files = new DocMountFilesRepository();
  const folders = new DocMountFoldersRepository();
  chunks = new DocMountChunksRepository();
  // First access mints each table.
  await files.findBySha256('seed');
  await folders.findByMountPointId('seed');
  await new DocMountDocumentsRepository().findByFileId('seed');
  await chunks.findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qt-folder-index-'));
  mountPoint = folderStore();

  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: links,
    docMountFiles: files,
    docMountFolders: folders,
    docMountChunks: chunks,
    docMountPoints: {
      findById: jest.fn(async () => mountPoint),
      updateScanStatus: jest.fn(async () => undefined),
      updateLastScanned: jest.fn(async () => undefined),
    },
  } as never);
});

afterEach(async () => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  await fs.rm(root, { recursive: true, force: true });
});

describe('the file-type gate', () => {
  it('matches patterns without regard to case', () => {
    expect(matchesPattern('Report.PDF', '*.pdf')).toBe(true);
    expect(matchesPattern('notes/Plan.Md', '*.md')).toBe(true);
    expect(matchesPattern('notes.md', '*.MD')).toBe(true);
    expect(matchesPattern(path.join('vault', '.Obsidian', 'app.json'), '.obsidian')).toBe(true);
    expect(matchesPattern('Report.pdf.bak', '*.pdf')).toBe(false);
  });

  it('gives a folder store the files its patterns admit, and a database store every type it can read', () => {
    const store = folderStore({ basePath: '/nowhere' });
    expect(indexedFileType(store, 'Report.PDF')).toBe('pdf');
    expect(indexedFileType(store, 'Notes.MD')).toBe('markdown');
    expect(indexedFileType(store, 'x.json')).toBeNull();
    expect(indexedFileType(store, 'song.m4a')).toBeNull();
    expect(indexedFileType(store, '.obsidian/notes.md')).toBeNull();
    expect(indexedFileType({ ...store, includePatterns: [...store.includePatterns, '*.json'] }, 'x.json')).toBe('json');
    // An extension pattern excludes a folder named with it, as the walk does.
    expect(indexedFileType({ ...store, excludePatterns: ['*.bundle'] }, 'App.bundle/readme.md')).toBeNull();
    expect(indexedFileType({ ...store, mountType: 'database' }, 'x.json')).toBe('json');
  });
});

describe('Markdown in a folder store', () => {
  it('keeps its headings: every chunk knows its section, as in a database store', async () => {
    await put('ledger.md', SECTIONED);

    const result = await scanMountPoint(mountPoint);

    expect(result.filesNew).toBe(1);
    const link = linkAt('ledger.md')!;
    const rows = chunkRows(link.id);
    expect(rows.length).toBeGreaterThan(1);
    // Each chunk carries the heading in force where it starts.
    expect(rows.every(r => r.headingContext !== null)).toBe(true);
    expect(rows.map(r => r.headingContext)).toEqual(expect.arrayContaining(['The Harbour Ledger', 'Departures']));
    // The very chunks a database store builds from the same text.
    expect(rows.map(r => ({ content: r.content, headingContext: r.headingContext }))).toEqual(
      chunkDocument(SECTIONED).map(c => ({ content: c.content, headingContext: c.headingContext })),
    );
    expect(link.chunkCount).toBe(rows.length);
  });

  it('keeps them when a write re-chunks the file too', async () => {
    const abs = await put('ledger.md', '# Old\n\nfirst draft');
    await processMountFile(mountPoint, abs, 'ledger.md');
    await fs.writeFile(abs, SECTIONED);

    await reindexSingleFile(MP, 'ledger.md', abs);

    const rows = chunkRows(linkAt('ledger.md')!.id);
    expect(rows.map(r => r.headingContext)).toEqual(expect.arrayContaining(['The Harbour Ledger', 'Departures']));
  });
});

// #429: a file moved out of `Disguises/` is re-opened by its path alone, since
// its link kept no record of what its frontmatter asked for. The next pass over
// its unchanged bytes closes what the file itself closes, and opens nothing.
describe('an unchanged Markdown file whose link is more open than its frontmatter', () => {
  const flagsAt = (relativePath: string) =>
    db.prepare('SELECT allowCharacterRead, allowCharacterWrite, allowEmbed FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?')
      .get(MP, relativePath) as { allowCharacterRead: number; allowCharacterWrite: number; allowEmbed: number };
  const CLOSED_NOTE = '---\ncharacter_read: false\n---\n\n# Private\n\nNot for the cast.\n';

  it('is closed as its frontmatter asks by the next pass', async () => {
    const abs = await put('Notes/private.md', CLOSED_NOTE);
    await processMountFile(mountPoint, abs, 'Notes/private.md');
    const link = linkAt('Notes/private.md')!;
    expect(flagsAt('Notes/private.md').allowCharacterRead).toBe(0);
    // What a move out of Disguises/ leaves behind: every flag open.
    await links.updatePolicyFlags(link.id, { allowEmbed: true, allowCharacterRead: true, allowCharacterWrite: true });

    const outcome = await processMountFile(mountPoint, abs, 'Notes/private.md');

    expect(outcome.status).toBe('unchanged');
    // `character_read: false` closes writing and embedding with it.
    expect(flagsAt('Notes/private.md')).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });
  });

  it('never opens a flag on unchanged bytes', async () => {
    const abs = await put('Notes/open.md', '# Open\n\nFor everyone.\n');
    await processMountFile(mountPoint, abs, 'Notes/open.md');
    const link = linkAt('Notes/open.md')!;
    await links.updatePolicyFlags(link.id, { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false });

    await processMountFile(mountPoint, abs, 'Notes/open.md');

    expect(flagsAt('Notes/open.md')).toEqual({ allowCharacterRead: 0, allowCharacterWrite: 0, allowEmbed: 0 });
  });
});

describe('upper-case extensions', () => {
  it('indexes Report.PDF and Notes.MD under the default patterns', async () => {
    await put('Report.PDF', Buffer.from('%PDF-1.4 bytes'));
    await put('Notes.MD', '# Notes\n\nSomething worth finding.');

    const result = await scanMountPoint(mountPoint);

    expect(result.filesNew).toBe(2);
    expect(chunkRows(linkAt('Report.PDF')!.id)).toEqual([
      expect.objectContaining({ content: 'The quarterly report, extracted.' }),
    ]);
    expect(chunkRows(linkAt('Notes.MD')!.id)).toEqual([
      expect.objectContaining({ headingContext: 'Notes' }),
    ]);
  });
});

describe('a .json a tool wrote into a folder store', () => {
  it('is never indexed where the patterns do not take it, by the write or by a scan', async () => {
    const abs = await put('x.json', '{"inventory": ["lantern", "rope"]}');

    // What the document core does after doc_write_file.
    await reindexSingleFile(MP, 'x.json', abs);
    expect(linkAt('x.json')).toBeUndefined();

    const result = await scanMountPoint(mountPoint);
    expect(result.filesDeleted).toBe(0);
    expect(linkAt('x.json')).toBeUndefined();
  });

  it('is indexed, and survives the next scan, where the patterns take it', async () => {
    mountPoint = folderStore({ includePatterns: ['*.md', '*.json'] });
    const abs = await put('x.json', '{"inventory": ["lantern", "rope"]}');

    await reindexSingleFile(MP, 'x.json', abs);
    const link = linkAt('x.json');
    expect(link).toBeDefined();
    expect(chunkRows(link!.id)).toHaveLength(1);

    const result = await scanMountPoint(mountPoint);
    expect(result.filesDeleted).toBe(0);
    expect(linkAt('x.json')).toEqual(link);
  });
});

describe('two indexers of one file at once', () => {
  it('leave one set of chunks, matching the link\'s count', async () => {
    const abs = await put('ledger.md', '# Old\n\nfirst draft');
    await processMountFile(mountPoint, abs, 'ledger.md');
    await fs.writeFile(abs, SECTIONED);

    // The watcher, the write's re-chunk and a scan's pass, all at once.
    await Promise.all([
      processMountFile(mountPoint, abs, 'ledger.md'),
      reindexSingleFile(MP, 'ledger.md', abs),
      processMountFile(mountPoint, abs, 'LEDGER.md'),
    ]);

    const link = linkAt('ledger.md') ?? linkAt('LEDGER.md');
    const rows = chunkRows(link!.id);
    expect(rows).toHaveLength(chunkDocument(SECTIONED).length);
    expect(new Set(rows.map(r => r.chunkIndex)).size).toBe(rows.length);
    expect(link!.chunkCount).toBe(rows.length);
    expect((db.prepare('SELECT COUNT(*) AS c FROM doc_mount_chunks').get() as { c: number }).c).toBe(rows.length);
  });
});

describe('DocMountChunksRepository.replaceForLink', () => {
  it('replaces a link\'s chunks and its count together, or not at all', async () => {
    const abs = await put('ledger.md', SECTIONED);
    await processMountFile(mountPoint, abs, 'ledger.md');
    const link = linkAt('ledger.md')!;
    const before = chunkRows(link.id);

    // Any insert of this text fails, part-way through the replace.
    db.exec(`CREATE TRIGGER refuse_boom BEFORE INSERT ON doc_mount_chunks
             WHEN NEW.content = 'boom' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    await expect(chunks.replaceForLink(link.id, MP, [
      { chunkIndex: 0, content: 'fine', tokenCount: 1, headingContext: null },
      { chunkIndex: 1, content: 'boom', tokenCount: 1, headingContext: null },
    ])).rejects.toThrow('refused');

    expect(chunkRows(link.id)).toEqual(before);
    expect(linkAt('ledger.md')!.chunkCount).toBe(before.length);

    db.exec('DROP TRIGGER refuse_boom');
    await chunks.replaceForLink(link.id, MP, [
      { chunkIndex: 0, content: 'only this', tokenCount: 2, headingContext: 'Departures' },
    ]);
    expect(chunkRows(link.id)).toEqual([{ chunkIndex: 0, content: 'only this', headingContext: 'Departures' }]);
    expect(linkAt('ledger.md')!.chunkCount).toBe(1);
  });
});

describe('a file the store keeps in the database', () => {
  it('survives a scan of a folder store although it is not on disk', async () => {
    // A blob written with `assetStorage: 'database'` (a Console attachment in
    // Quilltap General after a Deconvert, say) has no copy on disk. The scan's
    // "deleted on disk" sweep used to remove its link, and with it the bytes.
    const bytes = Buffer.from('a picture of a lighthouse, as bytes');
    const { link: blobLink } = await links.linkBlobContent({
      mountPointId: MP,
      relativePath: 'console/lighthouse.webp',
      fileName: 'lighthouse.webp',
      folderId: null,
      originalFileName: 'lighthouse.webp',
      originalMimeType: 'image/webp',
      storedMimeType: 'image/webp',
      sha256: '',
      description: '',
      data: bytes,
    });
    // A file that really was on disk and is gone still leaves the index.
    const abs = await put('ledger.md', SECTIONED);
    await processMountFile(mountPoint, abs, 'ledger.md');
    await fs.rm(abs);

    const result = await scanMountPoint(mountPoint);

    expect(result.filesDeleted).toBe(1);
    expect(linkAt('ledger.md')).toBeUndefined();
    expect(linkAt('console/lighthouse.webp')?.id).toBe(blobLink.id);
    const blobRows = db.prepare('SELECT COUNT(*) AS c FROM doc_mount_blobs').get() as { c: number };
    expect(blobRows.c).toBe(1);
  });
});
