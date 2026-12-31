/**
 * Refactor 4.17 file identity, Phase 10: a document-store or characters bundle
 * carries the meta of its documents' and blobs' links as
 * `doc_mount_link_meta` records, and the store import writes each on the link
 * it wrote for that document or blob. Tags follow the tag map; subjects follow
 * the import's id maps and are kept when no map knows them (an item keeps its
 * id across an import); a record whose link this import did not write is
 * skipped.
 *
 * Guards: lib/import/quilltap-import/import-document-stores.ts
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

const globalRepos = {
  docMountPoints: { findAll: jest.fn(), update: jest.fn(), create: jest.fn(), findById: jest.fn(async (id: string) => ({ id, mountType: 'database' })) },
  docMountBlobs: { create: jest.fn(), updateExtractedText: jest.fn() },
  docMountFolders: { deleteByMountPointId: jest.fn(), create: jest.fn(), findByMountPointId: jest.fn(async () => []) },
  docMountFileLinks: { linkDocumentContent: jest.fn(), bindLinkGroup: jest.fn(), findByMountPointId: jest.fn(async () => []) },
  docMountLinkMeta: { addRows: jest.fn() },
};

jest.mock('@/lib/mount-index/delete-store-cascade', () => ({ emptyStore: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn(() => globalRepos) }));

import { importDocumentStores } from '../import-document-stores';
import type { ExportedDocumentStore, ExportedDocumentStoreLinkMeta } from '@/lib/export/types';
import type { ImportOptions, IdMappingState } from '../types';

const STORE = '10000000-0000-4000-8000-000000000001';
const LINK_PORTRAIT = '20000000-0000-4000-8000-000000000001';
const LINK_ELSEWHERE = '20000000-0000-4000-8000-000000000002';
const NEW_LINK = '30000000-0000-4000-8000-000000000001';
const OLD_CHAR = '40000000-0000-4000-8000-000000000001';
const NEW_CHAR = '40000000-0000-4000-8000-000000000002';
const OLD_CHAT = '50000000-0000-4000-8000-000000000001';
const NEW_CHAT = '50000000-0000-4000-8000-000000000002';
const OLD_MESSAGE = '60000000-0000-4000-8000-000000000001';
const NEW_MESSAGE = '60000000-0000-4000-8000-000000000002';
const ITEM = '70000000-0000-4000-8000-000000000001';
const OLD_TAG = '80000000-0000-4000-8000-000000000001';
const NEW_TAG = '80000000-0000-4000-8000-000000000002';
const NOW = '2026-12-12T10:00:00.000Z';

function makeIdMaps(): IdMappingState {
  return {
    tags: new Map([[OLD_TAG, NEW_TAG]]), characters: new Map([[OLD_CHAR, NEW_CHAR]]), chats: new Map([[OLD_CHAT, NEW_CHAT]]),
    connectionProfiles: new Map(), imageProfiles: new Map(), embeddingProfiles: new Map(),
    roleplayTemplates: new Map(), projects: new Map(), groups: new Map(),
    mountPoints: new Map(), storedFiles: new Map(),
    characterVaultMounts: new Map(), skippedCharacterVaults: new Set(),
    preserveIdsSkips: new Set(),
    wardrobeItems: new Map(),
    messages: new Map([[OLD_CHAT, new Map([[OLD_MESSAGE, NEW_MESSAGE]])]]),
    writtenChats: new Set(),
    sceneCloses: new Map(),
    writtenRows: new Set(),
  } as IdMappingState;
}

const store: ExportedDocumentStore = {
  id: STORE, name: 'Ada\'s Vault', basePath: '', mountType: 'database', storeType: 'character',
  includePatterns: [], excludePatterns: [], enabled: true,
};

const blob = {
  mountPointId: STORE, relativePath: 'images/ada.webp', originalFileName: 'ada.png', originalMimeType: 'image/png',
  storedMimeType: 'image/webp', sizeBytes: 3, sha256: 'b'.repeat(64), description: '', linkId: LINK_PORTRAIT,
  dataBase64: Buffer.from('ada').toString('base64'),
};

const metaRecord = (linkId: string, overrides: Partial<ExportedDocumentStoreLinkMeta> = {}): ExportedDocumentStoreLinkMeta => ({
  mountPointId: STORE,
  linkId,
  meta: {
    category: 'AVATAR', source: 'GENERATED', width: 512, height: 768, generationPrompt: 'a portrait',
    generationModel: 'paint-1', generationRevisedPrompt: null, generationKey: 'roll-key',
    generationModeration: 'moderated', tags: [OLD_TAG, ITEM], createdAt: NOW, updatedAt: NOW,
  },
  subjects: [OLD_CHAR, OLD_CHAT, OLD_MESSAGE, ITEM],
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  globalRepos.docMountPoints.findAll.mockResolvedValue([]);
  globalRepos.docMountPoints.create.mockImplementation(async (data: unknown, options?: { id?: string }) => ({ id: options?.id ?? STORE, ...(data as object) }));
  globalRepos.docMountBlobs.create.mockResolvedValue({ id: 'blob-new', linkId: NEW_LINK, fileId: 'content-new' });
  globalRepos.docMountLinkMeta.addRows.mockImplementation(async (meta: unknown[], subjects: unknown[]) => ({ meta: meta.length, subjects: subjects.length }));
});

it("writes each record's meta and subjects on the link the import wrote, through the id maps", async () => {
  const idMaps = makeIdMaps();
  const warnings: string[] = [];

  const counts = await importDocumentStores(
    [store], [], [], [blob], [], { conflictStrategy: 'skip' } as ImportOptions, {} as never, idMaps, warnings,
    // One for the blob, one for a link the bundle's records never wrote here.
    [metaRecord(LINK_PORTRAIT), metaRecord(LINK_ELSEWHERE)],
  );

  expect(idMaps.storedFiles.get(LINK_PORTRAIT)).toBe(NEW_LINK);
  expect(globalRepos.docMountLinkMeta.addRows).toHaveBeenCalledTimes(1);
  const [meta, subjects] = globalRepos.docMountLinkMeta.addRows.mock.calls[0];
  expect(meta).toEqual([expect.objectContaining({
    linkId: NEW_LINK, category: 'AVATAR', source: 'GENERATED', width: 512, height: 768,
    generationKey: 'roll-key', generationModeration: 'moderated',
    // A tag follows the tag map; an item id is kept.
    tags: [NEW_TAG, ITEM],
    createdAt: NOW, updatedAt: NOW,
  })]);
  // Character, chat and message follow their maps; the item keeps its id.
  expect(subjects.map((s: { linkId: string; subjectId: string }) => [s.linkId, s.subjectId])).toEqual([
    [NEW_LINK, NEW_CHAR],
    [NEW_LINK, NEW_CHAT],
    [NEW_LINK, NEW_MESSAGE],
    [NEW_LINK, ITEM],
  ]);
  expect(counts.linkMeta).toBe(1);
  expect(warnings).toEqual([]);
});

it('skips a malformed record with a warning', async () => {
  const idMaps = makeIdMaps();
  const warnings: string[] = [];

  await importDocumentStores(
    [store], [], [], [blob], [], { conflictStrategy: 'skip' } as ImportOptions, {} as never, idMaps, warnings,
    [metaRecord(LINK_PORTRAIT, { meta: { ...metaRecord(LINK_PORTRAIT).meta, category: 'BACKUP' as never } })],
  );

  expect(globalRepos.docMountLinkMeta.addRows).not.toHaveBeenCalled();
  expect(warnings.some((w) => w.includes('malformed'))).toBe(true);
});

it('writes nothing for an older bundle that carries no meta records', async () => {
  const counts = await importDocumentStores(
    [store], [], [], [blob], [], { conflictStrategy: 'skip' } as ImportOptions, {} as never, makeIdMaps(), [],
  );
  expect(globalRepos.docMountLinkMeta.addRows).not.toHaveBeenCalled();
  expect(counts.linkMeta).toBe(0);
});
