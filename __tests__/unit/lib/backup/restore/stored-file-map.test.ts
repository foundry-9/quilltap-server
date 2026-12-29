/**
 * Restore's `storedFiles` map (refactor 4.17 file identity spec §5.9, Phases
 * 5 and 10) against real SQLite: a main database and a mount index, as a
 * restore leaves them. The map is folded from the backup's own rows, links,
 * blobs and aliases before anything is written (`foldLegacyFileRows`), and
 * applied once every row is in (`applyRestoredFileFold`); here the "backup"
 * is what each test seeds, read back as the fold's input.
 *
 * A backup made before the Phase 4 reference rewrite holds `files.id`s where
 * references now hold link ids, and carries no aliases. Restored after the
 * migration has run here, nothing else would re-address them, and from
 * Phase 5 a stored reference that is a `files.id` names nothing. The fold maps
 * each carried row to its link by the migration's rule, the apply step records
 * the alias under the id the backup's text quotes and rewrites every holder,
 * so the attachments and avatars end as link ids that resolve. No `files`
 * row is written (refactor 4.17 Phase 11): what only a carried row knew (its
 * caption, its project, the folder a re-filed file recorded) lands on the
 * link it maps to. The `files` table below is the test's fixture for the
 * backup's `files.json` rows, read back as the fold's input.
 *
 * Guards:
 *   - lib/backup/restore/legacy-migrations.ts (`foldLegacyFileRows`)
 *   - lib/backup/restore/stored-file-map.ts (`applyRestoredFileFold`)
 *   - lib/files/legacy-row-aliases.ts (shared with the migration)
 */

import path from 'path';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/database/repositories/main-db', () => ({
  requireMainDb: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => (global as Record<string, unknown>).__testMountDb ?? null),
  isMountIndexDegraded: jest.fn(() => !(global as Record<string, unknown>).__testMountDb),
}));

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));

jest.mock('@/lib/startup/settle-legacy-file-references', () => ({
  rewriteStoreHeldReferences: jest.fn(async () => ({
    projectsUpdated: 1, itemsUpdated: 2, archivedVaultsSkipped: 0, folderStoresSkipped: 0, errors: 0,
  })),
}));

// The jest moduleNameMapper replaces the bare name with a no-op mock; use the
// real binding by absolute path (TESTING_GUIDE.md).
jest.mock('better-sqlite3', () => require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')));

import { applyRestoredFileFold, type ReplayedFileRow } from '@/lib/backup/restore/stored-file-map';
import { foldLegacyFileRows } from '@/lib/backup/restore/legacy-migrations';
import { getRepositories } from '@/lib/repositories/factory';
import { rewriteStoreHeldReferences } from '@/lib/startup/settle-legacy-file-references';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
import {
  DOC_MOUNT_LINK_ALIASES_INSERT_SQL,
  ensureDocMountLinkAliasesTable,
} from '@/lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import type { ReferenceRetargeter } from '@/lib/files/retarget-references';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const UPLOADS = 'mp-uploads';
const at = (minute: number): string => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

let mainDb: any;
let mountDb: any;

function makeMainDb() {
  const db = new Database(':memory:');
  registerTextCodecFunction(db);
  db.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "originalFilename" TEXT NOT NULL, "category" TEXT NOT NULL DEFAULT 'IMAGE',
      "storageKey" TEXT, "mountLinkId" TEXT, "createdAt" TEXT NOT NULL
    );
    CREATE TABLE "characters" ("id" TEXT PRIMARY KEY, "defaultImageId" TEXT, "avatarOverrides" TEXT DEFAULT '[]');
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "characterAvatars" TEXT, "storyBackgroundImageId" TEXT);
    CREATE TABLE "chat_avatar_timeline" ("id" TEXT PRIMARY KEY, "imageId" TEXT);
    CREATE TABLE "chat_messages" (
      "id" TEXT PRIMARY KEY, "content" TEXT, "attachments" TEXT DEFAULT '[]', "pendingExternalAttachments" TEXT
    );
    CREATE TABLE "chat_disguise_timeline" ("id" TEXT PRIMARY KEY, "snapshot" TEXT);
  `);
  return db;
}

function makeMountDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE "doc_mount_blobs" ("id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL);
    CREATE TABLE "doc_mount_file_links" (
      "id" TEXT PRIMARY KEY, "fileId" TEXT NOT NULL, "mountPointId" TEXT NOT NULL, "relativePath" TEXT NOT NULL,
      "fileName" TEXT NOT NULL, "originalFileName" TEXT, "createdAt" TEXT NOT NULL, "description" TEXT
    );
  `);
  ensureDocMountLinkAliasesTable(db);
  return db;
}

function seedContent(contentId: string, links: Array<{ id: string; path: string; createdAt: string }>) {
  mountDb.prepare('INSERT INTO doc_mount_blobs (id, fileId) VALUES (?, ?)').run(`blob-${contentId}`, contentId);
  for (const link of links) {
    mountDb
      .prepare('INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, originalFileName, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(link.id, contentId, UPLOADS, link.path, path.posix.basename(link.path), path.posix.basename(link.path), link.createdAt);
  }
}

function seedRow(id: string, opts: { content: string; name: string; createdAt: string; mountLinkId?: string | null }) {
  mainDb
    .prepare('INSERT INTO files (id, originalFilename, storageKey, mountLinkId, createdAt) VALUES (?, ?, ?, ?, ?)')
    .run(id, opts.name, `mount-blob:${UPLOADS}:blob-${opts.content}`, opts.mountLinkId ?? null, opts.createdAt);
}

/** The links repository the facts step reads and writes captions through, over the mount index. */
const linksRepo = () => ({
  findByIdsWithContent: async (ids: string[]) =>
    (mountDb.prepare('SELECT * FROM doc_mount_file_links').all() as Array<{ id: string }>).filter((l) => ids.includes(l.id)),
  update: jest.fn(async (id: string, data: { description: string }) => {
    mountDb.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run(data.description, id);
  }),
});

/** The repositories the step and the resolver read, over the mount index. */
function installRepos() {
  const addAliases = jest.fn(async (aliases: Array<{ legacyFileId: string; linkId: string; matchedBy: string }>) => {
    const insert = mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
    return aliases.reduce((sum, a) => sum + insert.run(a.legacyFileId, a.linkId, a.matchedBy, at(59)).changes, 0);
  });
  (getRepositories as jest.Mock).mockReturnValue({
    docMountLinkAliases: { addAliases },
    docMountFileLinks: linksRepo(),
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async () => new Map()),
      addSubject: jest.fn(async () => true),
      setRefiledFromFolder: jest.fn(async () => true),
    },
    projects: { findByIdRaw: jest.fn(async () => null) },
  });
  return addAliases;
}

/** The link an alias names for a retired id, as the alias door answers it. */
const aliasOf = (legacyFileId: string): string | null =>
  (mountDb.prepare('SELECT linkId FROM doc_mount_link_aliases WHERE legacyFileId = ?').get(legacyFileId) as { linkId: string } | undefined)?.linkId ?? null;

/** A resolver-facing view of the mount index, to check every rewritten id resolves. */
const resolverRepos = () => ({
  docMountFileLinks: {
    findByIdWithContent: async (id: string) => mountDb.prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) ?? null,
  },
  docMountLinkAliases: {
    findLinkIdByLegacyFileId: async (id: string) =>
      (mountDb.prepare('SELECT linkId FROM doc_mount_link_aliases WHERE legacyFileId = ?').get(id) as { linkId: string } | undefined)?.linkId ?? null,
  },
});

/** The alias table as a restore of its backup would hand it on. */
const tableAliases = () =>
  mountDb.prepare('SELECT legacyFileId, linkId, matchedBy FROM doc_mount_link_aliases').all() as Array<{ legacyFileId: string; linkId: string; matchedBy: 'recorded' | 'inferred' }>;

const value = (sql: string, ...params: unknown[]) => (mainDb.prepare(sql).get(...params) as Record<string, unknown>);

const parseIds = (v: unknown): string[] => (typeof v === 'string' ? JSON.parse(v) : Array.isArray(v) ? v : []);

/**
 * The fold over what a test seeded, read as the backup carried it: each
 * listed row (its id here and in the backup), carried when the backup carries
 * its blob, against every seeded link and blob.
 */
function foldSeeded(
  rows: ReadonlyArray<{ id: string; archivedId: string }>,
  carriedAliases: ReadonlyArray<{ legacyFileId: string; linkId: string; matchedBy: 'recorded' | 'inferred' }> = [],
  linkIdsWithMeta: string[] = [],
) {
  const fileRows = mainDb.prepare('SELECT * FROM files').all() as Array<Record<string, unknown>>;
  const blobs = mountDb.prepare('SELECT id, fileId FROM doc_mount_blobs').all() as Array<{ id: string; fileId: string }>;
  const blobIds = new Set(blobs.map((b) => b.id));
  return foldLegacyFileRows({
    rows: rows.map(({ id, archivedId }) => {
      const raw = fileRows.find((f) => f.id === id) as Record<string, unknown>;
      const storageKey = String(raw.storageKey ?? '');
      return {
        row: {
          ...raw,
          source: (raw.source as string) ?? 'UPLOADED',
          tags: parseIds(raw.tags),
          linkedTo: parseIds(raw.linkedTo),
          updatedAt: (raw.updatedAt as string) ?? (raw.createdAt as string),
        } as never,
        archivedId,
        carriedStorageKey: blobIds.has(storageKey.split(':')[2] ?? '') ? storageKey : null,
      };
    }),
    links: mountDb.prepare('SELECT * FROM doc_mount_file_links').all() as never,
    blobs,
    aliases: carriedAliases,
    linkIdsWithMeta,
  });
}

/** Fold what was seeded, then apply it, as a restore does at 22p. */
async function settle(
  rows: ReadonlyArray<{ id: string; archivedId: string }>,
  carriedAliases: ReadonlyArray<{ legacyFileId: string; linkId: string; matchedBy: 'recorded' | 'inferred' }> = [],
  replayed: ReplayedFileRow[] = [],
) {
  const fold = foldSeeded(rows, carriedAliases);
  return { fold, result: await applyRestoredFileFold(fold, replayed) };
}

beforeEach(() => {
  jest.clearAllMocks();
  mainDb = makeMainDb();
  mountDb = makeMountDb();
  (global as Record<string, unknown>).__testMainDb = mainDb;
  (global as Record<string, unknown>).__testMountDb = mountDb;
});

afterEach(() => {
  (global as Record<string, unknown>).__testMainDb = undefined;
  (global as Record<string, unknown>).__testMountDb = undefined;
  mainDb.close();
  mountDb.close();
});

/**
 * A pre-4.17 backup as a replace restore leaves it: rows under their archived
 * ids, links and blobs carried, references holding `files.id`s, no aliases.
 *   file-portrait → link-portrait (recorded)
 *   file-map → link-map (inferred; its `photos/` copy is passed over)
 *   file-gone → nothing (its blob did not come back)
 */
function seedPreCutoverBackup() {
  seedContent('content-portrait', [{ id: 'link-portrait', path: 'images/ada.webp', createdAt: at(1) }]);
  seedContent('content-map', [
    { id: 'link-map', path: 'chat/harbour-map.webp', createdAt: at(2) },
    { id: 'link-map-kept', path: 'photos/harbour-map.webp', createdAt: at(3) },
  ]);
  seedContent('content-notes', [{ id: 'link-notes', path: 'chat/notes.md', createdAt: at(4) }]);
  seedRow('file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1), mountLinkId: 'link-portrait' });
  seedRow('file-map', { content: 'content-map', name: 'harbour-map.webp', createdAt: at(2) });
  seedRow('file-gone', { content: 'content-gone', name: 'lost.webp', createdAt: at(5) });

  mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run(
    'char-ada', 'file-portrait', JSON.stringify([{ chatId: 'chat-1', imageId: 'file-map' }]),
  );
  mainDb.prepare('INSERT INTO chats VALUES (?, ?, ?)').run(
    'chat-1', JSON.stringify({ 'char-ada': { imageId: 'file-portrait', generatedAt: at(6) } }), 'file-map',
  );
  mainDb.prepare('INSERT INTO chat_avatar_timeline VALUES (?, ?)').run('tl-1', 'file-portrait');
  mainDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run(
    'msg-1',
    'The chart is here: /api/v1/files/file-map',
    // A row's id, a row whose bytes are gone, and an older chat's content id.
    JSON.stringify(['file-map', 'file-gone', 'content-notes']),
    JSON.stringify([{ fileId: 'file-map', filename: 'harbour-map.webp', mimeType: 'image/webp', sizeBytes: 1, downloadUrl: '/api/v1/files/file-map' }]),
  );
  mainDb.prepare('INSERT INTO chat_disguise_timeline VALUES (?, ?)').run('dg-1', JSON.stringify({ portraitImageId: 'file-portrait' }));
}

const RESTORED_ROWS = [
  { id: 'file-portrait', archivedId: 'file-portrait' },
  { id: 'file-map', archivedId: 'file-map' },
  { id: 'file-gone', archivedId: 'file-gone' },
];

describe('the file fold, applied — a replace restore of a backup made before Phase 4', () => {
  it('leaves link ids that resolve in every holder, and an alias for each mapped row', async () => {
    seedPreCutoverBackup();
    const addAliases = installRepos();

    const { fold, result } = await settle(RESTORED_ROWS);

    // The row whose blob the backup does not carry is left to the replay.
    expect(fold.result).toMatchObject({ rows: 3, mapped: 2, viaCarriedAlias: 0, replay: 1, unmatched: 0 });
    expect(fold.replay).toEqual(new Set(['file-gone']));
    expect(result).toMatchObject({ mapped: 2, replayed: 0, aliasesWritten: 2, warnings: [] });

    // Avatars.
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-portrait');
    expect(JSON.parse(value('SELECT avatarOverrides FROM characters').avatarOverrides as string)).toEqual([{ chatId: 'chat-1', imageId: 'link-map' }]);
    expect(JSON.parse(value('SELECT characterAvatars FROM chats').characterAvatars as string)['char-ada'].imageId).toBe('link-portrait');
    expect(value('SELECT imageId FROM chat_avatar_timeline').imageId).toBe('link-portrait');
    expect(JSON.parse(value('SELECT snapshot FROM chat_disguise_timeline').snapshot as string).portraitImageId).toBe('link-portrait');
    // The backdrop.
    expect(value('SELECT storyBackgroundImageId FROM chats').storyBackgroundImageId).toBe('link-map');
    // Attachments: the row's id becomes its link, the content id its oldest
    // link, and the reference to bytes that are gone is left as it is.
    const attachments = JSON.parse(value('SELECT attachments FROM chat_messages').attachments as string);
    expect(attachments).toEqual(['link-map', 'file-gone', 'link-notes']);
    const pending = JSON.parse(value('SELECT pendingExternalAttachments FROM chat_messages').pendingExternalAttachments as string);
    expect(pending[0]).toMatchObject({ fileId: 'link-map', downloadUrl: '/api/v1/files/link-map' });

    // Every rewritten reference resolves as a stored reference.
    for (const id of ['link-portrait', 'link-map', 'link-notes']) {
      expect(await resolveStoredFile(id, resolverRepos() as never)).toMatchObject({ linkId: id, via: 'link' });
    }
    // The prose that quotes the old id still opens, through the alias.
    expect(await resolveStoredFile('file-map', resolverRepos() as never, { fromText: true })).toMatchObject({ linkId: 'link-map', via: 'alias' });

    expect(addAliases).toHaveBeenCalledWith(expect.arrayContaining([
      { legacyFileId: 'file-portrait', linkId: 'link-portrait', matchedBy: 'recorded' },
      { legacyFileId: 'file-map', linkId: 'link-map', matchedBy: 'inferred' },
    ]));

    // Project backgrounds and item pictures go through the boot step's doors,
    // with the same map.
    expect(rewriteStoreHeldReferences).toHaveBeenCalledTimes(1);
    const retargeter = (rewriteStoreHeldReferences as jest.Mock).mock.calls[0][0] as ReferenceRetargeter;
    expect(retargeter.retarget('file-portrait')).toBe('link-portrait');
    expect(retargeter.retarget('file-gone')).toBeNull();
    expect(retargeter.retarget('link-map')).toBeNull();
    expect(result).toMatchObject({ projectsUpdated: 1, itemsUpdated: 2 });
  });

  it('changes nothing on a second run', async () => {
    seedPreCutoverBackup();
    installRepos();
    await settle(RESTORED_ROWS);
    const before = mainDb.prepare('SELECT attachments, pendingExternalAttachments FROM chat_messages').get();

    const again = await settle(RESTORED_ROWS, tableAliases());

    expect(again.fold.result.viaCarriedAlias).toBe(2);
    expect(again.result).toMatchObject({ aliasesWritten: 0, rowsRewritten: 0 });
    expect(mainDb.prepare('SELECT attachments, pendingExternalAttachments FROM chat_messages').get()).toEqual(before);
  });
});

describe('the file fold, applied — other backups', () => {
  it('a new-account restore of a backup made before Phase 4: aliases under the archived and the new row ids, and the rows answer their links', async () => {
    seedContent('content-portrait', [{ id: 'link-new-portrait', path: 'images/ada.webp', createdAt: at(1) }]);
    seedRow('new-file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1) });
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('new-char', 'new-file-portrait', '[]');
    const addAliases = installRepos();

    await settle([{ id: 'new-file-portrait', archivedId: 'old-file-portrait' }]);

    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-new-portrait');
    expect(addAliases).toHaveBeenCalledWith([
      { legacyFileId: 'old-file-portrait', linkId: 'link-new-portrait', matchedBy: 'inferred' },
      { legacyFileId: 'new-file-portrait', linkId: 'link-new-portrait', matchedBy: 'inferred' },
    ]);
    // The row's id here answers its link through its alias.
    expect(aliasOf('new-file-portrait')).toBe('link-new-portrait');
  });

  it("a new-account restore of a backup made after Phase 4: the backup's alias answers for the row's new id too", async () => {
    // The backup carried `old-file → old-link`; the remap gave the row and the
    // link fresh ids, and the alias came back with its link remapped.
    seedContent('content-portrait', [{ id: 'link-copy', path: 'images/ada.webp', createdAt: at(1) }]);
    seedRow('new-file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1) });
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('new-char', 'link-copy', '[]');
    const carried = [{ legacyFileId: 'old-file-portrait', linkId: 'link-copy', matchedBy: 'inferred' as const }];
    mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL).run('old-file-portrait', 'link-copy', 'inferred', at(0));
    const addAliases = installRepos();

    const { fold, result } = await settle([{ id: 'new-file-portrait', archivedId: 'old-file-portrait' }], carried);

    expect(fold.result.viaCarriedAlias).toBe(1);
    expect(result).toMatchObject({ aliasesWritten: 1 });
    expect(addAliases).toHaveBeenCalledWith([{ legacyFileId: 'new-file-portrait', linkId: 'link-copy', matchedBy: 'inferred' }]);
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-copy');
    expect(aliasOf('new-file-portrait')).toBe('link-copy');
  });

  it("a new-account restore of this same instance's backup ends on the copy's links, never the original's", async () => {
    // The instance: its own row `file-portrait`, aliased by Phase 4 to `link-original`.
    seedContent('content-portrait', [
      { id: 'link-original', path: 'images/ada.webp', createdAt: at(1) },
      // The restored copy's link to the same bytes, in the copy's store.
      { id: 'link-copy', path: 'images/ada-copy.webp', createdAt: at(2) },
    ]);
    mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL).run('file-portrait', 'link-original', 'inferred', at(0));
    // The copy: a fresh row, and a reference the remap pointed at it.
    seedRow('copy-file-portrait', { content: 'content-portrait', name: 'ada-copy.webp', createdAt: at(2) });
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('copy-char', 'copy-file-portrait', '[]');
    // The backup's own alias, as restored: its link remapped to the copy's.
    const carried = [{ legacyFileId: 'file-portrait', linkId: 'link-copy', matchedBy: 'inferred' as const }];
    installRepos();

    // The backup carries only the copy's link: the fold never sees the instance's.
    const fold = foldLegacyFileRows({
      rows: [{
        row: { id: 'copy-file-portrait', originalFilename: 'ada-copy.webp', category: 'IMAGE', source: 'UPLOADED', tags: [], linkedTo: [], mountLinkId: null, createdAt: at(2), updatedAt: at(2) } as never,
        archivedId: 'file-portrait',
        carriedStorageKey: `mount-blob:${UPLOADS}:blob-content-portrait`,
      }],
      links: [{ id: 'link-copy', fileId: 'content-portrait', mountPointId: UPLOADS, relativePath: 'images/ada-copy.webp', fileName: 'ada-copy.webp', originalFileName: 'ada-copy.webp', createdAt: at(2) }],
      blobs: [{ id: 'blob-content-portrait', fileId: 'content-portrait' }],
      aliases: carried,
      linkIdsWithMeta: [],
    });
    await applyRestoredFileFold(fold, []);

    expect(fold.result.viaCarriedAlias).toBe(1);
    expect(value('SELECT defaultImageId FROM characters WHERE id = ?', 'copy-char').defaultImageId).toBe('link-copy');
    expect(aliasOf('copy-file-portrait')).toBe('link-copy');
    // The instance's own alias is untouched.
    expect((mountDb.prepare('SELECT linkId FROM doc_mount_link_aliases WHERE legacyFileId = ?').get('file-portrait') as { linkId: string }).linkId).toBe('link-original');
  });

  it('a backup made after Phase 4 is left as it is: references are link ids, and its carried aliases stand', async () => {
    seedContent('content-portrait', [{ id: 'link-portrait', path: 'images/ada.webp', createdAt: at(1) }]);
    seedRow('file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1) });
    mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL).run('file-portrait', 'link-portrait', 'inferred', at(0));
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('char-ada', 'link-portrait', '[]');
    mainDb.prepare('INSERT INTO chat_messages VALUES (?, ?, ?, ?)').run('msg-1', 'hello', JSON.stringify(['link-portrait']), null);
    const addAliases = installRepos();

    const { fold, result } = await settle([{ id: 'file-portrait', archivedId: 'file-portrait' }], tableAliases());

    expect(fold.result.viaCarriedAlias).toBe(1);
    expect(result).toMatchObject({ aliasesWritten: 0, rowsRewritten: 0 });
    expect(addAliases).toHaveBeenCalledWith([]);
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-portrait');
  });

  it('maps a replayed row to the link its replay wrote, aliased under the archived id and its id here', async () => {
    // A disk-keyed row the replay re-ingested into a fresh link (`link-replayed`).
    seedContent('content-replayed', [{ id: 'link-replayed', path: 'restored/ada.webp', createdAt: at(7) }]);
    mainDb
      .prepare('INSERT INTO files (id, originalFilename, storageKey, mountLinkId, createdAt) VALUES (?, ?, ?, ?, ?)')
      .run('new-file-ada', 'ada.webp', `mount-blob:${UPLOADS}:blob-content-replayed`, 'link-replayed', at(7));
    // The new-account remap pointed the reference at the row's new id.
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('new-char', 'new-file-ada', '[]');
    const addAliases = installRepos();
    const fold = foldLegacyFileRows({ rows: [], links: [], blobs: [], aliases: [], linkIdsWithMeta: [] });

    const result = await applyRestoredFileFold(fold, [{ id: 'new-file-ada', archivedId: 'old-file-ada', linkId: 'link-replayed' }]);

    expect(result).toMatchObject({ mapped: 1, replayed: 1, aliasesWritten: 2 });
    expect(addAliases).toHaveBeenCalledWith([
      { legacyFileId: 'old-file-ada', linkId: 'link-replayed', matchedBy: 'recorded' },
      { legacyFileId: 'new-file-ada', linkId: 'link-replayed', matchedBy: 'recorded' },
    ]);
    // The reference is re-addressed to the replay's link.
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-replayed');
  });

  it("a carried link that did not land: its rows are matched again to the links that did, with a warning", async () => {
    // The backup carried `link-lost` for the portrait, but 22d could not write
    // it (its path was taken). This instance holds the same content in the
    // same store at `link-here`.
    seedContent('content-portrait', [{ id: 'link-here', path: 'images/ada.webp', createdAt: at(1) }]);
    seedRow('file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1), mountLinkId: 'link-lost' });
    // A row whose content no landed link holds: it keeps its old id.
    seedRow('file-chart', { content: 'content-chart', name: 'chart.webp', createdAt: at(2), mountLinkId: 'link-chart-lost' });
    mountDb.prepare('INSERT INTO doc_mount_blobs (id, fileId) VALUES (?, ?)').run('blob-content-chart', 'content-chart');
    mainDb.prepare('INSERT INTO characters VALUES (?, ?, ?)').run('char-ada', 'file-portrait', '[]');
    mainDb.prepare('INSERT INTO chats VALUES (?, ?, ?)').run('chat-1', null, 'file-chart');
    const addAliases = installRepos();

    // The fold saw the backup's links, which name `link-lost` and `link-chart-lost`.
    const fold = foldLegacyFileRows({
      rows: [
        {
          row: { id: 'file-portrait', originalFilename: 'ada.webp', category: 'IMAGE', source: 'UPLOADED', tags: [], linkedTo: [], mountLinkId: 'link-lost', createdAt: at(1), updatedAt: at(1) } as never,
          archivedId: 'file-portrait',
          carriedStorageKey: `mount-blob:${UPLOADS}:blob-content-portrait`,
        },
        {
          row: { id: 'file-chart', originalFilename: 'chart.webp', category: 'IMAGE', source: 'UPLOADED', tags: [], linkedTo: [], mountLinkId: 'link-chart-lost', createdAt: at(2), updatedAt: at(2) } as never,
          archivedId: 'file-chart',
          carriedStorageKey: `mount-blob:${UPLOADS}:blob-content-chart`,
        },
      ],
      links: [
        { id: 'link-lost', fileId: 'content-portrait', mountPointId: UPLOADS, relativePath: 'images/ada.webp', fileName: 'ada.webp', originalFileName: 'ada.webp', createdAt: at(1) },
        { id: 'link-chart-lost', fileId: 'content-chart', mountPointId: UPLOADS, relativePath: 'charts/chart.webp', fileName: 'chart.webp', originalFileName: 'chart.webp', createdAt: at(2) },
      ],
      blobs: [
        { id: 'blob-content-portrait', fileId: 'content-portrait' },
        { id: 'blob-content-chart', fileId: 'content-chart' },
      ],
      aliases: [],
      linkIdsWithMeta: [],
    });
    expect(fold.storedFiles).toEqual(new Map([['file-portrait', 'link-lost'], ['file-chart', 'link-chart-lost']]));

    const result = await applyRestoredFileFold(fold, []);

    expect(result).toMatchObject({ notLanded: 2, rematched: 1, mapped: 1 });
    expect(result.warnings).toEqual([
      '2 restored file(s) matched a stored copy that did not come back; 1 found another copy of the same content, and 1 keep their old id',
    ]);
    // The reference names the link that is here, never the one that is not.
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('link-here');
    expect(value('SELECT storyBackgroundImageId FROM chats').storyBackgroundImageId).toBe('file-chart');
    // No alias names a link that is not here.
    expect(addAliases).toHaveBeenCalledWith([{ legacyFileId: 'file-portrait', linkId: 'link-here', matchedBy: 'inferred' }]);
  });

  it('warns and changes nothing when the mount index is unavailable', async () => {
    seedPreCutoverBackup();
    installRepos();
    const fold = foldSeeded(RESTORED_ROWS);
    (global as Record<string, unknown>).__testMountDb = undefined;

    const result = await applyRestoredFileFold(fold, []);

    expect(result.warnings).toHaveLength(1);
    expect(value('SELECT defaultImageId FROM characters').defaultImageId).toBe('file-portrait');
  });
});

describe('the file fold — link meta for a backup made before 4.18 (refactor 4.17 Phases 7 and 10)', () => {
  const CHAT = '11111111-1111-4111-8111-111111111111';
  const MESSAGE = '22222222-2222-4222-8222-222222222222';
  const CHARACTER = '33333333-3333-4333-8333-333333333333';
  // Link ids are UUIDs, as every real link's is: the meta schema holds them to it.
  const LINK_PORTRAIT = '44444444-4444-4444-8444-444444444444';
  const LINK_MAP = '55555555-5555-4555-8555-555555555555';
  const LINK_MAP_KEPT = '66666666-6666-4666-8666-666666666666';
  const LINK_BACKDROP = '77777777-7777-4777-8777-777777777777';
  const PROJECT = '88888888-8888-4888-8888-888888888888';
  const PROJECT_GONE = '99999999-9999-4999-8999-999999999999';
  const ROWS = [
    { id: 'file-portrait', archivedId: 'file-portrait' },
    { id: 'file-map', archivedId: 'file-map' },
    { id: 'file-gone', archivedId: 'file-gone' },
  ];

  /** Three restored rows with the meta columns a real `files` table has. */
  function seedBackup() {
    for (const column of ['source TEXT', 'width REAL', 'height REAL', 'generationPrompt TEXT', 'generationModel TEXT',
      'generationRevisedPrompt TEXT', 'generationKey TEXT', 'generationModeration TEXT', "tags TEXT DEFAULT '[]'",
      "linkedTo TEXT DEFAULT '[]'", 'updatedAt TEXT', 'description TEXT', 'projectId TEXT', 'folderPath TEXT']) {
      mainDb.exec(`ALTER TABLE files ADD COLUMN ${column}`);
    }
    seedContent('content-portrait', [{ id: LINK_PORTRAIT, path: 'images/ada.webp', createdAt: at(1) }]);
    seedContent('content-map', [
      { id: LINK_MAP, path: 'chat/harbour-map.webp', createdAt: at(2) },
      { id: LINK_MAP_KEPT, path: 'photos/harbour-map.webp', createdAt: at(3) },
    ]);
    seedRow('file-portrait', { content: 'content-portrait', name: 'ada.webp', createdAt: at(1), mountLinkId: LINK_PORTRAIT });
    seedRow('file-map', { content: 'content-map', name: 'harbour-map.webp', createdAt: at(2) });
    seedRow('file-gone', { content: 'content-gone', name: 'lost.webp', createdAt: at(5) });
    mainDb.prepare(`UPDATE files SET source = 'GENERATED', width = 512, height = 768, generationPrompt = 'a portrait',
      generationKey = 'roll-key', tags = ?, linkedTo = ?, updatedAt = createdAt WHERE id = 'file-portrait'`)
      .run(JSON.stringify([CHARACTER]), JSON.stringify([CHAT, CHARACTER]));
    mainDb.prepare(`UPDATE files SET category = 'ATTACHMENT', source = 'UPLOADED', linkedTo = ?, updatedAt = createdAt WHERE id = 'file-map'`)
      .run(JSON.stringify([CHAT, MESSAGE]));
    mainDb.prepare(`UPDATE files SET source = 'UPLOADED', updatedAt = createdAt WHERE id = 'file-gone'`).run();
  }

  /** The real link meta repository over the test's mount index. */
  function installMetaRepo() {
    const { DocMountLinkMetaRepository } = jest.requireActual('@/lib/database/repositories/doc-mount-link-meta.repository');
    (global as Record<string, unknown>).__quilltapMountIndexDatabase = mountDb;
    (global as Record<string, unknown>).__quilltapMountIndexDegraded = false;
    const metaRepo = new DocMountLinkMetaRepository();
    const addAliases = jest.fn(async (aliases: Array<{ legacyFileId: string; linkId: string; matchedBy: string }>) => {
      const insert = mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
      return aliases.reduce((sum, a) => sum + insert.run(a.legacyFileId, a.linkId, a.matchedBy, at(59)).changes, 0);
    });
    (getRepositories as jest.Mock).mockReturnValue({
      docMountLinkAliases: { addAliases },
      docMountLinkMeta: metaRepo,
      docMountFileLinks: linksRepo(),
      // Here, though its store cannot be read: only the row says whether a project is here.
      projects: { findByIdRaw: jest.fn(async (id: string) => (id === PROJECT ? { id } : null)) },
    });
    return metaRepo;
  }

  afterEach(() => {
    (global as Record<string, unknown>).__quilltapMountIndexDatabase = undefined;
  });

  it('plans each mapped row\'s meta and subjects onto the link it maps the row to, and none for a row with no link', async () => {
    seedBackup();
    const metaRepo = installMetaRepo();

    // As restore does at 22d-ter, then 22p.
    const fold = foldSeeded(ROWS);
    const written = await metaRepo.addRows(fold.meta, fold.subjects);
    const result = await applyRestoredFileFold(fold, []);

    expect(result).toMatchObject({ mapped: 2, warnings: [] });
    expect(written.meta).toBe(2);
    const meta = await metaRepo.findByLinkIds([LINK_PORTRAIT, LINK_MAP, LINK_MAP_KEPT]);
    expect(meta.get(LINK_PORTRAIT)).toMatchObject({
      category: 'IMAGE', source: 'GENERATED', width: 512, height: 768, generationPrompt: 'a portrait',
      generationKey: 'roll-key', tags: [CHARACTER],
    });
    expect(meta.get(LINK_MAP)).toMatchObject({ category: 'ATTACHMENT', source: 'UPLOADED' });
    expect(meta.has(LINK_MAP_KEPT)).toBe(false);
    expect((await metaRepo.findLinksBySubject(CHAT)).sort()).toEqual([LINK_PORTRAIT, LINK_MAP].sort());
    expect(await metaRepo.findLinksBySubject(MESSAGE)).toEqual([LINK_MAP]);
  });

  it('keeps meta the backup carried (restored before the fold\'s)', async () => {
    seedBackup();
    const metaRepo = installMetaRepo();
    await metaRepo.upsertLinkMeta(LINK_PORTRAIT, { meta: { category: 'AVATAR', source: 'UPLOADED' } });

    const fold = foldSeeded(ROWS, [], [LINK_PORTRAIT]);
    const written = await metaRepo.addRows(fold.meta, fold.subjects);

    expect(fold.result.metaCarried).toBe(1);
    expect(fold.meta.map((m) => m.linkId)).toEqual([LINK_MAP]);
    expect(written.meta).toBe(1);
    expect((await metaRepo.findByLinkIds([LINK_PORTRAIT])).get(LINK_PORTRAIT)).toMatchObject({ category: 'AVATAR', source: 'UPLOADED' });
  });

  it('lands what only the rows knew on their links: caption, project (when here), re-filed folder; and writes no files row', async () => {
    seedBackup();
    // A story background Quilltap had re-filed under `restored/`: its row
    // recorded the folder its path no longer says.
    seedContent('content-backdrop', [{ id: LINK_BACKDROP, path: 'restored/harbour-dusk.webp', createdAt: at(4) }]);
    seedRow('file-backdrop', { content: 'content-backdrop', name: 'harbour-dusk.webp', createdAt: at(4), mountLinkId: LINK_BACKDROP });
    mainDb.prepare(`UPDATE files SET source = 'GENERATED', folderPath = '/story-backgrounds/', updatedAt = createdAt WHERE id = 'file-backdrop'`).run();
    mainDb.prepare(`UPDATE files SET description = 'Ada at the window', projectId = ? WHERE id = 'file-portrait'`).run(PROJECT);
    mainDb.prepare(`UPDATE files SET projectId = ? WHERE id = 'file-map'`).run(PROJECT_GONE);
    // The map's link already has a caption of its own: it stands.
    mountDb.prepare('UPDATE doc_mount_file_links SET description = ? WHERE id = ?').run('The harbour chart', LINK_MAP);
    mainDb.prepare(`UPDATE files SET description = 'An older caption' WHERE id = 'file-map'`).run();
    const metaRepo = installMetaRepo();
    const rowsBefore = (mainDb.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number }).n;

    const fold = foldSeeded([...ROWS, { id: 'file-backdrop', archivedId: 'file-backdrop' }]);
    await metaRepo.addRows(fold.meta, fold.subjects);
    const result = await applyRestoredFileFold(fold, []);

    expect(result).toMatchObject({ mapped: 3, captionsWritten: 1, projectSubjectsWritten: 1, refiledFoldersWritten: 1, warnings: [] });
    const caption = (id: string) => (mountDb.prepare('SELECT description FROM doc_mount_file_links WHERE id = ?').get(id) as { description: string | null }).description;
    expect(caption(LINK_PORTRAIT)).toBe('Ada at the window');
    expect(caption(LINK_MAP)).toBe('The harbour chart');
    // The project that is here is a subject; the one that is not is left off.
    expect(await metaRepo.findLinksBySubject(PROJECT)).toEqual([LINK_PORTRAIT]);
    expect(await metaRepo.findLinksBySubject(PROJECT_GONE)).toEqual([]);
    expect((await metaRepo.findByLinkIds([LINK_BACKDROP])).get(LINK_BACKDROP)).toMatchObject({ refiledFromFolder: '/story-backgrounds/' });
    // Restore writes no `files` row: the fixture table holds only what the test seeded.
    expect((mainDb.prepare('SELECT COUNT(*) AS n FROM files').get() as { n: number }).n).toBe(rowsBefore);

    // A second run changes nothing.
    const again = await applyRestoredFileFold(foldSeeded([...ROWS, { id: 'file-backdrop', archivedId: 'file-backdrop' }]), []);
    expect(again).toMatchObject({ captionsWritten: 0, projectSubjectsWritten: 0, refiledFoldersWritten: 0 });
  });
});
