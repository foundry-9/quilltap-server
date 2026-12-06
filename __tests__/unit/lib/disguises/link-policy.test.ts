/**
 * @jest-environment node
 *
 * The link policy follows the path (disguises spec, "Keeping characters out
 * of `Disguises/`"): a document or blob written under `Disguises/` is closed
 * to characters and never embedded, whatever its frontmatter or the caller
 * says; `moveLink` and `addLinkAt` re-derive the flags from the destination,
 * so a file moved in closes and one moved out opens.
 *
 * Real SQLite, as `doc-mount-move-link.test.ts`.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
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
  throw new Error('link-policy.test: no real SQLite binding available');
}
const Database = loadDriver();

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');
const MP = randomUUID();

let db: any;
let links: DocMountFileLinksRepository;

async function writeDoc(relativePath: string, content: string, flags: { allowCharacterRead?: boolean } = {}) {
  const { link } = await links.linkDocumentContent({
    mountPointId: MP,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    fileType: 'markdown',
    content,
    contentSha256: sha(content),
    plainTextLength: content.length,
    fileSizeBytes: Buffer.byteLength(content, 'utf-8'),
    ...flags,
  });
  return link;
}

const flagsOf = (linkId: string) =>
  db.prepare('SELECT allowEmbed, allowCharacterRead, allowCharacterWrite FROM doc_mount_file_links WHERE id = ?').get(linkId) as {
    allowEmbed: number;
    allowCharacterRead: number;
    allowCharacterWrite: number;
  };
const CLOSED = { allowEmbed: 0, allowCharacterRead: 0, allowCharacterWrite: 0 };
const OPEN = { allowEmbed: 1, allowCharacterRead: 1, allowCharacterWrite: 1 };

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  const folders = new DocMountFoldersRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await folders.findByMountPointId('seed');
  const documents = new DocMountDocumentsRepository();
  await documents.findByFileId('seed');
  await new DocMountChunksRepository().findByLinkId('seed');
  await new DocMountBlobsRepository().findByFileId('seed');
  await links.findByMountPointId('seed');

  jest.mocked(getRepositories).mockReturnValue({ docMountFileLinks: links, docMountFolders: folders, docMountDocuments: documents } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

it('closes a document written under Disguises/, whatever its frontmatter or the caller says', async () => {
  const link = await writeDoc('Disguises/Count Orlov.md', '---\ncharacter_read: true\n---\nA count.', { allowCharacterRead: true });
  expect(flagsOf(link.id)).toEqual(CLOSED);
  const elsewhere = await writeDoc('Notes/Count Orlov.md', 'A count.');
  expect(flagsOf(elsewhere.id)).toEqual(OPEN);
});

it('closes a blob linked under Disguises/images/', async () => {
  const data = Buffer.from('not really an image');
  const { link } = await links.linkBlobContent({
    mountPointId: MP,
    relativePath: 'Disguises/images/d1/portrait.bin',
    fileName: 'portrait.bin',
    folderId: null,
    originalFileName: 'portrait.bin',
    originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream',
    sha256: sha('x'),
    data,
    normalizeImages: false,
  } as never);
  expect(flagsOf(link.id)).toEqual(CLOSED);
});

it('a move into Disguises/ closes the file; a move out re-derives it from its frontmatter', async () => {
  const link = await writeDoc('Notes/Orlov.md', '---\nembed: false\n---\nA count.');
  expect(flagsOf(link.id)).toEqual({ allowEmbed: 0, allowCharacterRead: 1, allowCharacterWrite: 1 });

  await links.moveLink(link.id, { mountPointId: MP, relativePath: 'Disguises/Orlov.md', fileName: 'Orlov.md', folderId: null });
  expect(flagsOf(link.id)).toEqual(CLOSED);

  await links.moveLink(link.id, { mountPointId: MP, relativePath: 'Notes/Back.md', fileName: 'Back.md', folderId: null });
  expect(flagsOf(link.id)).toEqual({ allowEmbed: 0, allowCharacterRead: 1, allowCharacterWrite: 1 });
});

it('a move that touches no Disguises/ path leaves the flags as they are', async () => {
  const link = await writeDoc('Notes/Hidden.md', '---\ncharacter_read: false\n---\nSecret.');
  await links.moveLink(link.id, { mountPointId: MP, relativePath: 'Other/Hidden.md', fileName: 'Hidden.md', folderId: null });
  expect(flagsOf(link.id)).toEqual(CLOSED);
});

it('a copy into Disguises/ is closed; a copy out of it opens', async () => {
  const open = await writeDoc('Notes/Orlov.md', 'A count.');
  const copyIn = await links.addLinkAt(open.id, { mountPointId: MP, relativePath: 'Disguises/Orlov.md', fileName: 'Orlov.md', folderId: null });
  expect(flagsOf(copyIn as string)).toEqual(CLOSED);
  expect(flagsOf(open.id)).toEqual(OPEN);

  const copyOut = await links.addLinkAt(copyIn as string, { mountPointId: MP, relativePath: 'Notes/Again.md', fileName: 'Again.md', folderId: null });
  expect(flagsOf(copyOut as string)).toEqual(OPEN);
});
