/**
 * Refactor 4.13 — one delete path for the mount index. Every way a file
 * leaves a store goes through `removeLinkTx` / `removeLinksTx`
 * (`doc-mount-file-links.repository.ts`): the link's chunks go explicitly,
 * a hard-link group left with one member is dissolved, the content row and
 * its payload are collected only when no link is left, and the mount's chunk
 * cache is dropped.
 *
 * The tables are the ones the repositories mint lazily from their Zod schemas
 * (`generateDDL`), which carry no foreign keys — the shape fresh installs have
 * (#189). Nothing here may lean on a cascade.
 *
 * Covers:
 *   - removing a chunked document leaves no chunk rows (#189);
 *   - two stores share a file; emptying one leaves the other readable (#191);
 *   - `doc_delete_blob` drops the blob's chunks, dissolves a link group of
 *     one and invalidates the mount, and refuses a document path;
 *   - a link's aliases (`doc_mount_link_aliases`, refactor 4.17 Phase 4) go
 *     with it, and nobody else's do; a mount index with no alias table yet
 *     is no failure (every other test here runs without one);
 *   - a link's meta and subjects (refactor 4.17 Phase 7) go with it too,
 *     stay with a `moveLink`, and `addLinkAt` copies the meta less
 *     `generationKey` and never the subjects.
 */

import path from 'path';
import { createHash, randomUUID } from 'crypto';

// Load the real binding by ABSOLUTE root path (see TESTING_GUIDE.md).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const mockInvalidateMountPoint = jest.fn();
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateMountPoint: (...args: unknown[]) => mockInvalidateMountPoint(...args),
  invalidateAll: jest.fn(),
  getChunksForMountPoints: jest.fn(),
}));

jest.mock('@/lib/doc-edit', () => {
  const actual = jest.requireActual('@/lib/doc-edit') as Record<string, unknown>;
  return {
    ...actual,
    getAccessibleMountPoints: jest.fn(),
    resolveMountPointRef: jest.fn(async (ref: string) => ref),
  };
});

jest.mock('@/lib/tools/handlers/doc-edit/shared', () => {
  const actual = jest.requireActual('@/lib/tools/handlers/doc-edit/shared') as Record<string, unknown>;
  return {
    ...actual,
    collectPeerCharacterIdsForReads: jest.fn(async () => []),
    actingCharacterIsOpaqueToVaults: jest.fn(async () => false),
    assertWriteDoesNotTargetPeerVault: jest.fn(async () => undefined),
    resolveActorOrigin: jest.fn(async () => undefined),
    docStoreUriFor: jest.fn(async () => 'qtap://Lore/x'),
  };
});

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianDeleteAnnouncement: jest.fn(),
  postLibrarianBlobWriteAnnouncement: jest.fn(),
  documentHiddenFromCharacters: jest.fn(async () => false),
  contentHiddenFromCharacters: jest.fn(() => false),
}));

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getAccessibleMountPoints } from '@/lib/doc-edit';
import {
  DocMountFileLinksRepository,
  removeLinkTx,
  removeLinksTx,
  type RemovedLink,
  removeMountLinksTx,
} from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';
import { DocMountLinkAliasesRepository } from '@/lib/database/repositories/doc-mount-link-aliases.repository';
import { DocMountLinkMetaRepository } from '@/lib/database/repositories/doc-mount-link-meta.repository';
import { deleteStoreCascade } from '@/lib/mount-index/delete-store-cascade';
import { handleDeleteBlob } from '@/lib/tools/handlers/doc-edit/blob-handlers';
import { offeredTools } from '@/lib/tools/effects';

const sha = (s: string) => createHash('sha256').update(s, 'utf-8').digest('hex');

const SHARED = '# Lore\nThe same words, in two stores.';
const MP_A = randomUUID();
const MP_B = randomUUID();
const PNG = Buffer.from('not really a png, but bytes all the same');

let db: any;

/** Clear a store of its links, as the swap of its contents and its delete do. */
const emptyStore = (mountPointId: string) => db.transaction(() => removeMountLinksTx(db, mountPointId))();
let links: DocMountFileLinksRepository;
let blobs: DocMountBlobsRepository;
let documents: DocMountDocumentsRepository;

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

async function writeBlob(mountPointId: string, relativePath: string, data: Buffer = PNG) {
  const { link } = await links.linkBlobContent({
    mountPointId,
    relativePath,
    fileName: path.posix.basename(relativePath),
    folderId: null,
    originalFileName: path.posix.basename(relativePath),
    originalMimeType: 'application/octet-stream',
    storedMimeType: 'application/octet-stream',
    sha256: createHash('sha256').update(data).digest('hex'),
    data,
    normalizeImages: false,
  });
  return link;
}

function addChunk(linkId: string, mountPointId: string): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO doc_mount_chunks (id, linkId, mountPointId, chunkIndex, content, tokenCount, embedding, createdAt, updatedAt)
     VALUES (?, ?, ?, 0, 'chunk text', 2, ?, ?, ?)`
  ).run(id, linkId, mountPointId, Buffer.from([1, 2, 3, 4]), now, now);
  return id;
}

const count = (sql: string, ...params: unknown[]): number =>
  (db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...params) as { c: number }).c;

function contentOf(linkId: string): string | undefined {
  const row = db.prepare(
    `SELECT d.content AS content FROM doc_mount_file_links l
     JOIN doc_mount_documents d ON d.fileId = l.fileId
     WHERE l.id = ?`
  ).get(linkId) as { content: string } | undefined;
  return row?.content;
}

const groupOf = (linkId: string): string | null =>
  (db.prepare('SELECT linkGroupId FROM doc_mount_file_links WHERE id = ?').get(linkId) as { linkGroupId: string | null }).linkGroupId;

beforeEach(async () => {
  jest.spyOn(logger, 'warn').mockImplementation(() => {});
  jest.spyOn(logger, 'debug').mockImplementation(() => {});
  jest.spyOn(logger, 'info').mockImplementation(() => {});
  mockInvalidateMountPoint.mockClear();

  db = new Database(':memory:');
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = db;
  (globalThis as Record<string, unknown>).__quilltapMountIndexDegraded = false;

  links = new DocMountFileLinksRepository();
  blobs = new DocMountBlobsRepository();
  documents = new DocMountDocumentsRepository();
  await new DocMountFilesRepository().findBySha256('seed');
  await new DocMountFoldersRepository().findByMountPointId('seed');
  await documents.findByFileId('seed');
  await new DocMountChunksRepository().findByLinkId('seed');
  await blobs.findByFileId('seed');
  await links.findByMountPointId('seed');

  jest.mocked(getRepositories).mockReturnValue({
    // The writers' guard reads the store before every change (#424).
    docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle' })) },
    docMountFileLinks: links,
    docMountBlobs: blobs,
    docMountDocuments: documents,
    // The managed-file gates ask whose store this is; here, no one's.
    characters: { findHoldersOfStores: async () => [] },
    projects: { findHoldersOfStores: async () => [] },
    groups: { findHoldersOfStores: async () => [] },
  } as never);
});

afterEach(() => {
  jest.restoreAllMocks();
  try { db.close(); } catch { /* ignore */ }
  (globalThis as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
});

describe('removeLinkTx — the one way a link leaves', () => {
  it('the generated tables carry no foreign keys (the precondition)', () => {
    expect(db.prepare('PRAGMA foreign_key_list(doc_mount_chunks)').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_list(doc_mount_file_links)').all()).toEqual([]);
  });

  it('drops the chunks, the link and the content of a chunked document (#189)', async () => {
    const link = await writeDoc(MP_A, 'gone.md', '# Gone');
    addChunk(link.id, MP_A);
    addChunk(link.id, MP_A);

    const removed = db.transaction(() => removeLinkTx(db, link.id))();

    expect(removed).toEqual({ fileId: link.fileId, fileCollected: true, mountPointId: MP_A });
    expect(count('doc_mount_chunks')).toBe(0);
    expect(count('doc_mount_file_links')).toBe(0);
    expect(count('doc_mount_files')).toBe(0);
    expect(count('doc_mount_documents')).toBe(0);
  });

  it('answers null for a link that is not there', () => {
    expect(db.transaction(() => removeLinkTx(db, 'no-such-link'))()).toBeNull();
  });

  it('dissolves a hard-link group left with one member', async () => {
    const a = await writeDoc(MP_A, 'a.md', SHARED);
    const b = await writeDoc(MP_B, 'b.md', SHARED);
    await links.bindLinkGroup(a.id, b.id);
    expect(groupOf(b.id)).not.toBeNull();

    const removed = db.transaction(() => removeLinkTx(db, a.id))();

    expect(removed?.fileCollected).toBe(false);
    expect(groupOf(b.id)).toBeNull();
    expect(contentOf(b.id)).toBe(SHARED);
  });

  it('removeLinksTx removes several links and reports each mount touched', async () => {
    const a = await writeDoc(MP_A, 'one.md', '# One');
    const b = await writeDoc(MP_B, 'two.md', '# Two');
    addChunk(a.id, MP_A);
    addChunk(b.id, MP_B);

    const removed: RemovedLink[] = db.transaction(() => removeLinksTx(db, [a.id, b.id, 'missing']))();

    expect(removed.map(r => r.mountPointId).sort()).toEqual([MP_A, MP_B].sort());
    expect(removed.every(r => r.fileCollected)).toBe(true);
    expect(count('doc_mount_chunks')).toBe(0);
    expect(count('doc_mount_files')).toBe(0);
  });

  it('deleteWithGC runs it and invalidates the mount', async () => {
    const link = await writeDoc(MP_A, 'gone.md', '# Gone');
    addChunk(link.id, MP_A);
    mockInvalidateMountPoint.mockClear();

    expect(await links.deleteWithGC(link.id)).toEqual({ fileId: link.fileId, fileGC: true });

    expect(count('doc_mount_chunks')).toBe(0);
    expect(mockInvalidateMountPoint).toHaveBeenCalledWith(MP_A);
  });

  it('the repository\'s own delete(id) is the same door, not a bare row delete', async () => {
    const a = await writeDoc(MP_A, 'a.md', SHARED);
    const b = await writeDoc(MP_B, 'b.md', SHARED);
    await links.bindLinkGroup(a.id, b.id);
    const solo = await writeDoc(MP_A, 'solo.md', '# Mine alone');
    addChunk(a.id, MP_A);
    addChunk(solo.id, MP_A);
    mockInvalidateMountPoint.mockClear();

    expect(await links.delete(a.id)).toBe(true);
    expect(await links.delete(solo.id)).toBe(true);
    expect(await links.delete('no-such-link')).toBe(false);

    // Chunks went with their links, the group of one was dissolved, and
    // content no link holds any more was collected.
    expect(count('doc_mount_chunks')).toBe(0);
    expect(groupOf(b.id)).toBeNull();
    expect(count('doc_mount_files WHERE id = ?', solo.fileId)).toBe(0);
    expect(count('doc_mount_documents WHERE fileId = ?', solo.fileId)).toBe(0);
    expect(contentOf(b.id)).toBe(SHARED);
    expect(mockInvalidateMountPoint).toHaveBeenCalledWith(MP_A);
  });
});

describe('a link\'s aliases go with it (refactor 4.17 Phase 4)', () => {
  let aliases: DocMountLinkAliasesRepository;
  const aliasedIds = (): string[] =>
    (db.prepare('SELECT legacyFileId FROM doc_mount_link_aliases ORDER BY legacyFileId').all() as Array<{ legacyFileId: string }>)
      .map(r => r.legacyFileId);

  beforeEach(() => {
    aliases = new DocMountLinkAliasesRepository();
  });

  it('removeLinkTx deletes the link\'s aliases in its transaction and keeps the others', async () => {
    const gone = await writeBlob(MP_A, 'chat/gone.png');
    const kept = await writeBlob(MP_A, 'chat/kept.png', Buffer.from('other bytes'));
    const [oldA, oldB, oldC] = [randomUUID(), randomUUID(), randomUUID()].sort();
    await aliases.addAliases([
      { legacyFileId: oldA, linkId: gone.id, matchedBy: 'recorded' },
      { legacyFileId: oldB, linkId: gone.id, matchedBy: 'inferred' },
      { legacyFileId: oldC, linkId: kept.id, matchedBy: 'inferred' },
    ]);

    db.transaction(() => removeLinkTx(db, gone.id))();

    expect(aliasedIds()).toEqual([oldC]);
    expect(await aliases.findLinkIdByLegacyFileId(oldA)).toBeNull();
    expect(await aliases.findLinkIdByLegacyFileId(oldC)).toBe(kept.id);
  });

  it('a failure later in the transaction puts the aliases back with the link', async () => {
    const link = await writeBlob(MP_A, 'chat/stays.png');
    const old = randomUUID();
    await aliases.addAliases([{ legacyFileId: old, linkId: link.id, matchedBy: 'recorded' }]);

    expect(() => db.transaction(() => {
      removeLinkTx(db, link.id);
      throw new Error('later step failed');
    })()).toThrow('later step failed');

    expect(aliasedIds()).toEqual([old]);
    expect(count('doc_mount_file_links WHERE id = ?', link.id)).toBe(1);
  });

  it('emptying a store takes its links\' aliases, not another store\'s', async () => {
    const inA = await writeBlob(MP_A, 'chat/a.png');
    const inB = await writeBlob(MP_B, 'chat/b.png', Buffer.from('b bytes'));
    const [oldA, oldB] = [randomUUID(), randomUUID()];
    await aliases.addAliases([
      { legacyFileId: oldA, linkId: inA.id, matchedBy: 'inferred' },
      { legacyFileId: oldB, linkId: inB.id, matchedBy: 'inferred' },
    ]);

    emptyStore(MP_A);

    expect(aliasedIds()).toEqual([oldB]);
  });

  it('addAliases never replaces an alias, and findAllWithLiveLink drops one whose link has gone', async () => {
    const live = await writeBlob(MP_A, 'chat/live.png');
    const old = randomUUID();
    const dangling = randomUUID();
    expect(await aliases.addAliases([{ legacyFileId: old, linkId: live.id, matchedBy: 'recorded' }])).toBe(1);
    expect(await aliases.addAliases([{ legacyFileId: old, linkId: randomUUID(), matchedBy: 'inferred' }])).toBe(0);
    // Written by hand: no writer makes an alias to a link that is not there.
    db.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'inferred', ?)`).run(dangling, randomUUID(), new Date().toISOString());

    expect(await aliases.findLinkIdByLegacyFileId(old)).toBe(live.id);
    expect((await aliases.findAllWithLiveLink()).map(a => a.legacyFileId)).toEqual([old]);
    expect(await aliases.verifyStructure()).toBeNull();
  });

  it('answers many rows\' live aliases in one read, and a link\'s retired ids in alias order (refactor 4.17 Phase 5)', async () => {
    const live = await writeBlob(MP_A, 'chat/many.png');
    const [first, second, unaliased, dangling] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await aliases.addAliases([
      { legacyFileId: first, linkId: live.id, matchedBy: 'inferred', createdAt: '2026-01-01T00:00:00.000Z' },
      { legacyFileId: second, linkId: live.id, matchedBy: 'inferred', createdAt: '2026-02-01T00:00:00.000Z' },
    ]);
    db.prepare(`INSERT INTO doc_mount_link_aliases VALUES (?, ?, 'inferred', ?)`).run(dangling, randomUUID(), new Date().toISOString());

    const found = await aliases.findLinkIdsByLegacyFileIds([first, second, unaliased, dangling, first]);
    // The dangling alias names a link that is not there: absent, like no alias.
    expect(Object.fromEntries(found)).toEqual({ [first]: live.id, [second]: live.id });
    expect(await aliases.findLinkIdsByLegacyFileIds([])).toEqual(new Map());
    expect(await aliases.findLegacyFileIdsByLinkId(live.id)).toEqual([first, second]);
    expect(await aliases.findLegacyFileIdsByLinkId(randomUUID())).toEqual([]);
  });
});

describe('a link\'s meta and subjects go with it, stay with a move, and are copied less the key (refactor 4.17 Phase 7)', () => {
  let meta: DocMountLinkMetaRepository;
  const metaRow = (linkId: string) => db.prepare('SELECT * FROM doc_mount_link_meta WHERE linkId = ?').get(linkId);
  const subjectsOf = (linkId: string): string[] =>
    (db.prepare('SELECT subjectId FROM doc_mount_link_subjects WHERE linkId = ? ORDER BY subjectId').all(linkId) as Array<{ subjectId: string }>)
      .map(r => r.subjectId);
  const ROLL = {
    category: 'IMAGE' as const,
    source: 'GENERATED' as const,
    width: 832,
    height: 1216,
    generationPrompt: 'a portrait in oils',
    generationModel: 'painter-2',
    generationRevisedPrompt: 'a portrait in oils, revised',
    generationKey: 'roll-key',
    generationModeration: 'uncensored-routed' as const,
  };

  beforeEach(() => {
    meta = new DocMountLinkMetaRepository();
  });

  it('removeLinkTx deletes the link\'s meta and subjects in its transaction and keeps the others\'', async () => {
    const gone = await writeBlob(MP_A, 'chat/gone.png');
    const kept = await writeBlob(MP_A, 'chat/kept.png', Buffer.from('other bytes'));
    const [chat, message] = [randomUUID(), randomUUID()];
    await meta.upsertLinkMeta(gone.id, { meta: ROLL, subjects: [chat, message] });
    await meta.upsertLinkMeta(kept.id, { meta: { category: 'IMAGE', source: 'UPLOADED' }, subjects: [chat] });

    db.transaction(() => removeLinkTx(db, gone.id))();

    expect(metaRow(gone.id)).toBeUndefined();
    expect(subjectsOf(gone.id)).toEqual([]);
    expect(metaRow(kept.id)).toMatchObject({ source: 'UPLOADED' });
    expect(subjectsOf(kept.id)).toEqual([chat]);
    expect(await meta.findLinksBySubject(chat)).toEqual([kept.id]);
  });

  it('a failure later in the transaction puts the meta and subjects back with the link', async () => {
    const link = await writeBlob(MP_A, 'chat/stays.png');
    const subject = randomUUID();
    await meta.upsertLinkMeta(link.id, { meta: ROLL, subjects: [subject] });

    expect(() => db.transaction(() => {
      removeLinkTx(db, link.id);
      throw new Error('later step failed');
    })()).toThrow('later step failed');

    expect(metaRow(link.id)).toMatchObject({ generationKey: 'roll-key' });
    expect(subjectsOf(link.id)).toEqual([subject]);
  });

  it('removeLinksTx and emptying a store take every removed link\'s meta and subjects, not another store\'s', async () => {
    const a1 = await writeBlob(MP_A, 'chat/a1.png');
    const a2 = await writeBlob(MP_A, 'chat/a2.png', Buffer.from('a2 bytes'));
    const b = await writeBlob(MP_B, 'chat/b.png', Buffer.from('b bytes'));
    for (const link of [a1, a2, b]) await meta.upsertLinkMeta(link.id, { meta: ROLL, subjects: [randomUUID()] });

    db.transaction(() => removeLinksTx(db, [a1.id]))();
    expect(metaRow(a1.id)).toBeUndefined();
    emptyStore(MP_A);

    expect(metaRow(a2.id)).toBeUndefined();
    expect(subjectsOf(a2.id)).toEqual([]);
    expect(metaRow(b.id)).toBeDefined();
    expect(subjectsOf(b.id)).toHaveLength(1);
  });

  it('a mount index with no meta tables yet is no failure for a delete', async () => {
    const link = await writeBlob(MP_A, 'chat/no-meta-tables.png');
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'doc_mount_link_meta'`).get()).toBeUndefined();
    expect(db.transaction(() => removeLinkTx(db, link.id))()).toMatchObject({ fileCollected: true });
  });

  it('moveLink keeps the link\'s meta and subjects (it keeps its id)', async () => {
    const link = await writeBlob(MP_A, 'chat/moving.png');
    const subject = randomUUID();
    await meta.upsertLinkMeta(link.id, { meta: ROLL, subjects: [subject] });

    const moved = await links.moveLink(link.id, { mountPointId: MP_B, relativePath: 'photos/moving.png', fileName: 'moving.png', folderId: null });

    expect(moved?.id).toBe(link.id);
    expect(metaRow(link.id)).toMatchObject({ generationKey: 'roll-key', source: 'GENERATED' });
    expect(subjectsOf(link.id)).toEqual([subject]);
  });

  it('addLinkAt copies the descriptive meta to the new link, never generationKey or subjects', async () => {
    const source = await writeBlob(MP_A, 'images/history/roll.png');
    const [chat, tag] = [randomUUID(), randomUUID()];
    await meta.upsertLinkMeta(source.id, { meta: { ...ROLL, tags: [tag] }, subjects: [chat] });

    const copyId = await links.addLinkAt(source.id, { mountPointId: MP_A, relativePath: 'photos/roll.png', fileName: 'roll.png', folderId: null }) as string;

    expect(copyId).toBeTruthy();
    const copied = (await meta.findByLinkIds([copyId])).get(copyId);
    expect(copied).toMatchObject({
      linkId: copyId,
      category: 'IMAGE',
      source: 'GENERATED',
      width: 832,
      height: 1216,
      generationPrompt: 'a portrait in oils',
      generationModel: 'painter-2',
      generationRevisedPrompt: 'a portrait in oils, revised',
      generationModeration: 'uncensored-routed',
      tags: [tag],
      generationKey: null,
    });
    expect(subjectsOf(copyId)).toEqual([]);
    // The source keeps its own: the roll is still the one link with the key.
    expect((await meta.findByGenerationKey('roll-key')).map(m => m.linkId)).toEqual([source.id]);
    expect(subjectsOf(source.id)).toEqual([chat]);
  });

  it('removeSubjects takes a staying link\'s subjects (all, or the named ones), leaving its meta and other links\' (refactor 4.17 Phase 8)', async () => {
    const link = await writeBlob(MP_A, 'chat/dissociated.png');
    const other = await writeBlob(MP_A, 'chat/other.png', Buffer.from('other bytes'));
    const [chat, message, character] = [randomUUID(), randomUUID(), randomUUID()];
    await meta.upsertLinkMeta(link.id, { meta: ROLL, subjects: [chat, message, character] });
    await meta.upsertLinkMeta(other.id, { meta: ROLL, subjects: [chat] });

    expect(await links.removeSubjects(link.id, [message])).toBe(1);
    expect(subjectsOf(link.id)).toEqual([chat, character].sort());
    expect(await links.removeSubjects(link.id, [])).toBe(0);

    expect(await links.removeSubjects(link.id)).toBe(2);
    expect(subjectsOf(link.id)).toEqual([]);
    expect(metaRow(link.id)).toMatchObject({ generationKey: 'roll-key' });
    expect(subjectsOf(other.id)).toEqual([chat]);
  });

  it('removeSubjects before the meta tables exist removes nothing and does not fail', async () => {
    const link = await writeBlob(MP_A, 'chat/early.png');
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'doc_mount_link_subjects'`).get()).toBeUndefined();
    expect(await links.removeSubjects(link.id)).toBe(0);
  });

  it('addLinkAt of a link with no meta, or before the meta tables exist, copies nothing and still adds the link', async () => {
    const source = await writeBlob(MP_A, 'chat/plain.png');
    const first = await links.addLinkAt(source.id, { mountPointId: MP_B, relativePath: 'chat/plain.png', fileName: 'plain.png', folderId: null }) as string;
    expect(first).toBeTruthy();

    await meta.verifyStructure();
    const second = await links.addLinkAt(source.id, { mountPointId: MP_B, relativePath: 'chat/plain-2.png', fileName: 'plain-2.png', folderId: null }) as string;
    expect(second).toBeTruthy();
    expect(metaRow(second)).toBeUndefined();
  });
});

describe('emptying a store keeps content another store links (#191)', () => {
  async function seedShared() {
    const a = await writeDoc(MP_A, 'lore.md', SHARED);
    const b = await writeDoc(MP_B, 'lore.md', SHARED);
    expect(a.fileId).toBe(b.fileId);
    addChunk(a.id, MP_A);
    addChunk(b.id, MP_B);
    const solo = await writeDoc(MP_A, 'solo.md', '# Mine alone');
    addChunk(solo.id, MP_A);
    // A chunk whose mountPointId names this store but whose link is gone.
    addChunk(randomUUID(), MP_A);
    return { a, b, solo };
  }

  it('removeMountLinksTx drops this store\'s links, chunks and exclusive content only', async () => {
    const { a, b, solo } = await seedShared();

    const cleared = emptyStore(MP_A);

    expect(cleared.links).toBe(2);
    expect(cleared.chunks).toBe(3);
    expect(count('doc_mount_file_links WHERE mountPointId = ?', MP_A)).toBe(0);
    expect(count('doc_mount_chunks WHERE mountPointId = ?', MP_A)).toBe(0);
    expect(count('doc_mount_files WHERE id = ?', solo.fileId)).toBe(0);
    expect(count('doc_mount_documents WHERE fileId = ?', solo.fileId)).toBe(0);
    expect(count('doc_mount_files WHERE id = ?', a.fileId)).toBe(1);
    expect(contentOf(b.id)).toBe(SHARED);
    expect(count('doc_mount_chunks WHERE linkId = ?', b.id)).toBe(1);
  });

  it('the store cascade leaves the other store readable', async () => {
    const { b } = await seedShared();

    deleteStoreCascade(MP_A);

    expect(contentOf(b.id)).toBe(SHARED);
    expect(count('doc_mount_chunks WHERE linkId = ?', b.id)).toBe(1);
    expect(count('doc_mount_chunks WHERE mountPointId = ?', MP_A)).toBe(0);
  });
});

describe('doc_delete_blob goes through the one delete path', () => {
  const STORE = { id: MP_A, name: 'Lore', mountType: 'database' };
  const ctx = { userId: 'u1', chatId: 'chat-1', characterId: 'c1', projectId: 'p1', offer: offeredTools(['doc_delete_file']) };

  beforeEach(() => {
    jest.mocked(getAccessibleMountPoints).mockResolvedValue([STORE] as never);
  });

  it('drops the blob\'s chunks, dissolves its group of one and invalidates the mount', async () => {
    const blob = await writeBlob(MP_A, 'images/Map.bin');
    const twin = await writeBlob(MP_B, 'images/Map.bin');
    await links.bindLinkGroup(blob.id, twin.id);
    addChunk(blob.id, MP_A);
    mockInvalidateMountPoint.mockClear();

    // A different casing than the stored path still names the same blob.
    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'images/map.bin' }, ctx);

    expect(result.success).toBe(true);
    expect(count('doc_mount_file_links WHERE id = ?', blob.id)).toBe(0);
    expect(count('doc_mount_chunks WHERE linkId = ?', blob.id)).toBe(0);
    expect(groupOf(twin.id)).toBeNull();
    expect(await blobs.readDataByFileId(twin.fileId)).toEqual(PNG);
    expect(mockInvalidateMountPoint).toHaveBeenCalledWith(MP_A);
  });

  it('collects the blob bytes when its last link goes', async () => {
    const blob = await writeBlob(MP_A, 'images/solo.bin');

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'images/solo.bin' }, ctx);

    expect(result.success).toBe(true);
    expect(count('doc_mount_files WHERE id = ?', blob.fileId)).toBe(0);
    expect(count('doc_mount_blobs WHERE fileId = ?', blob.fileId)).toBe(0);
  });

  it('refuses a document path and deletes nothing', async () => {
    const doc = await writeDoc(MP_A, 'Notes/a.md', '# A note');
    addChunk(doc.id, MP_A);

    const result = await handleDeleteBlob({ mount_point: 'Lore', path: 'Notes/a.md' }, ctx);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/is a document.*doc_delete_file/);
    expect(contentOf(doc.id)).toBe('# A note');
    expect(count('doc_mount_chunks WHERE linkId = ?', doc.id)).toBe(1);
  });
});
