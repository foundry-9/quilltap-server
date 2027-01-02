/**
 * The archive service imports the character-vault module chain, which reaches
 * the real better-sqlite3 binding; under jsdom that binding segfaults at
 * worker teardown (established convention: real-binding suites run in node).
 */
import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories';
import { readError } from '../../../helpers/sqlite-fault';

if (typeof globalThis.ReadableStream === 'undefined') {
  const { ReadableStream } = require('stream/web');
  globalThis.ReadableStream = ReadableStream as typeof ReadableStream;
}

/** A stub of a repository method, which each test gives its answer. */
const stub = () => jest.fn<(...args: any[]) => any>();

const mockFindById = stub();
const mockFindByIdRaw = stub();
const mockUpdate = stub();
const mockFindArchiveHolder = stub();
const mockMemoriesFindByCharacterId = stub();
const mockFindChatsByCharacterId = stub();
const mockSetParticipantStatus = stub();
const mockCreateNdjsonStream = jest.fn();
const mockAssembleExportFromStream = jest.fn();
const mockResolveArchivePassphrase = jest.fn();
const mockEncryptArchive = jest.fn();
const mockDecryptArchive = jest.fn();
const mockRetireMemories = jest.fn();
const mockMemoryIndexReload = jest.fn();
const mockDocsByMountPoint = stub();
const mockBlobsByMountPoint = stub();
const mockLinksByMountPoint = stub();
const mockDeleteWithGC = stub();
const mockChunksByLinkId = stub();
const mockFoldersByMountPoint = stub();
const mockFolderDelete = stub();
const mockEmbeddingStatusDeleteByEntity = stub();
const mockIsEncryptedArchive = jest.fn();
const mockExecuteImport = jest.fn();
const mockReindexLinks = jest.fn();
const mockEnqueueEmbeddingJobs = jest.fn();
const mockMountPointFindById = stub();
const mockRefreshStats = stub();
const mockTimelineImageIds = stub();
const mockDisguisePortraitIds = stub();

const CHARACTER_ID = 'character-1';
const MOUNT_ID = 'mount-1';
const AVATAR_LINK_ID = 'link-avatar';
const OVERRIDE_LINK_ID = 'link-avatar-override';
/** The archived fixture character's bundle id (a bundle directory is a UUID). */
const ARCHIVE_ID = '00000000-0000-4000-8000-0000000000a1';

/**
 * The instance's `files/` directory for one test: a real temp dir, so the
 * bundle and its `bundle.json` sidecar are written and read for real.
 */
let filesDir = '';
const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

interface FixtureLink {
  id: string;
  relativePath: string;
  fileId: string;
}

/**
 * The default vault: the keep-set (a managed document, wardrobe content, the
 * avatar and an override image — both living under photos/) plus prunable
 * material (mail, a conversation summary, a spare photograph).
 */
function defaultVaultLinks(): FixtureLink[] {
  return [
    { id: 'link-props', relativePath: 'properties.json', fileId: 'file-props' },
    { id: 'link-wardrobe-json', relativePath: 'wardrobe.json', fileId: 'file-wardrobe-json' },
    { id: 'link-hat', relativePath: 'Wardrobe/top-hat.md', fileId: 'file-hat' },
    { id: 'link-sword', relativePath: 'Inventory/Weapons/sword.json', fileId: 'file-sword' },
    { id: AVATAR_LINK_ID, relativePath: 'photos/avatar.webp', fileId: 'file-avatar' },
    { id: OVERRIDE_LINK_ID, relativePath: 'photos/alternate.webp', fileId: 'file-override' },
    { id: 'link-mail', relativePath: 'Mail/letter.md', fileId: 'file-mail' },
    { id: 'link-summary', relativePath: 'Conversation Summaries/chat-1.md', fileId: 'file-summary' },
    { id: 'link-photo', relativePath: 'photos/beach.webp', fileId: 'file-photo' },
  ];
}

const DOOMED_LINK_IDS = ['link-mail', 'link-summary', 'link-photo'];
const KEPT_LINK_IDS = defaultVaultLinks()
  .map((l) => l.id)
  .filter((id) => !DOOMED_LINK_IDS.includes(id));

/** Mutable live view of the vault, so re-listing after the prune is honest. */
let liveLinks: FixtureLink[] = [];

function installMocks() {
  jest.resetModules();
  jest.clearAllMocks();

  jest.doMock('@/lib/export/ndjson-writer', () => ({
    __esModule: true,
    createNdjsonStream: mockCreateNdjsonStream,
  }));

  jest.doMock('@/lib/import/quilltap-import-stream', () => ({
    __esModule: true,
    assembleExportFromStream: mockAssembleExportFromStream,
  }));

  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-archive-service-'));
  tempDirs.push(filesDir);
  jest.doMock('@/lib/paths', () => ({
    __esModule: true,
    ...(jest.requireActual('@/lib/paths') as object),
    getFilesDir: () => filesDir,
  }));

  jest.doMock('@/lib/import/quilltap-import/execute', () => ({
    __esModule: true,
    executeImport: mockExecuteImport,
  }));

  jest.doMock('@/lib/mount-index/reindex', () => ({
    __esModule: true,
    reindexLinks: mockReindexLinks,
  }));

  jest.doMock('@/lib/mount-index/embedding-scheduler', () => ({
    __esModule: true,
    enqueueEmbeddingJobsForMountPoint: mockEnqueueEmbeddingJobs,
  }));

  jest.doMock('@/lib/memory/retire', () => ({
    __esModule: true,
    retireMemories: mockRetireMemories,
  }));

  jest.doMock('@/lib/memory/index-store', () => ({
    __esModule: true,
    memoryIndex: { reload: mockMemoryIndexReload },
  }));

  jest.doMock('@/lib/characters/archive-crypto', () => ({
    __esModule: true,
    resolveArchivePassphrase: mockResolveArchivePassphrase,
    encryptArchive: mockEncryptArchive,
    decryptArchive: mockDecryptArchive,
    isEncryptedArchive: mockIsEncryptedArchive,
  }));
}

/** The fake cipher: a visible prefix, trivially reversible for the tests. */
const ENC_PREFIX = Buffer.from('ENC!');

/** The rehydrate fixture bundle: bytes on the shelf and their true digest. */
const BUNDLE_PLAINTEXT = Buffer.from('{"kind":"__envelope__","format":"qtap-ndjson"}\n', 'utf8');
const BUNDLE_SHA = createHash('sha256').update(BUNDLE_PLAINTEXT).digest('hex');
const ENCRYPTED_BUNDLE = Buffer.concat([ENC_PREFIX, BUNDLE_PLAINTEXT]);

/**
 * Put the fixture character's bundle on disk: its bytes and its `bundle.json`
 * sidecar (`null` writes no sidecar), written directly so the test does not
 * lean on the module it exercises.
 */
function placeBundle(bytes: Buffer = ENCRYPTED_BUNDLE, sidecar: Record<string, unknown> | null = {}) {
  const dir = path.join(filesDir, ARCHIVE_ID);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'character-archive.qtap'), bytes);
  if (sidecar) {
    fs.writeFileSync(
      path.join(dir, 'bundle.json'),
      JSON.stringify({
        id: ARCHIVE_ID,
        sha256: BUNDLE_SHA,
        size: bytes.length,
        originalFilename: '2026-08-10T00-00-00-000Z-character-archive.qtap',
        mimeType: 'application/octet-stream',
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z',
        ...sidecar,
      })
    );
  }
}

/** The sidecar on disk for a bundle id. */
function sidecarOnDisk(id: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(filesDir, id, 'bundle.json'), 'utf8'));
}

/** Bundle directories the test run wrote (the rehydrate fixture's excluded). */
function writtenBundleIds(): string[] {
  return fs.readdirSync(filesDir).filter((name) => name !== ARCHIVE_ID);
}

/**
 * What `assembleExportFromStream` yields for a valid archive bundle: a
 * preserve-ids characters manifest carrying exactly this character.
 */
function rehydratableBundle(overrides: { manifest?: Record<string, unknown>; data?: Record<string, unknown> } = {}) {
  return {
    manifest: {
      format: 'quilltap-export',
      settings: { preserveIds: true },
      counts: {},
      ...overrides.manifest,
    },
    data: {
      characters: [{ id: CHARACTER_ID }],
      memories: [{ id: 'memory-1', characterId: CHARACTER_ID }],
      mountPoints: [{ id: MOUNT_ID }],
      ...overrides.data,
    },
  };
}

function successfulImportResult(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    imported: { memories: 1, documentStoreDocuments: 2, documentStoreBlobs: 1 },
    skipped: {},
    warnings: [],
    importedCharacterIds: [CHARACTER_ID],
    ...overrides,
  };
}

function loadArchiveService() {
  installMocks();
  const service = require('@/lib/characters/archive-service');

  return {
    archiveCharacter: service.archiveCharacter as typeof import('@/lib/characters/archive-service').archiveCharacter,
    rehydrateCharacter: service.rehydrateCharacter as typeof import('@/lib/characters/archive-service').rehydrateCharacter,
    CharacterRehydrationError: service.CharacterRehydrationError,
  };
}

/** A vault link the export writes as a blob (an image) rather than a text document. */
const isBlobLink = (link: FixtureLink): boolean => link.relativePath.endsWith('.webp');

/**
 * A bundle that agrees with the live fixture at the moment it is made: one
 * character, one memory, and the vault as `liveLinks` holds it — each text
 * document and blob carrying its link id, as the export writes them — with
 * footer counts that match the records.
 */
function consistentBundle(overrides: { counts?: Record<string, number>; data?: Record<string, unknown> } = {}) {
  const documents = liveLinks.filter((link) => !isBlobLink(link)).map((link) => ({ relativePath: link.relativePath, linkId: link.id }));
  const blobs = liveLinks.filter(isBlobLink).map((link) => ({ sha256: 'c'.repeat(64), relativePath: link.relativePath, linkId: link.id }));
  return {
    manifest: {
      counts: {
        characters: 1,
        memories: 1,
        documentStores: 1,
        documentStoreDocuments: documents.length,
        documentStoreBlobs: blobs.length,
        ...overrides.counts,
      },
    },
    data: {
      characters: [{ id: CHARACTER_ID }],
      memories: [{ id: 'memory-1', characterId: CHARACTER_ID }],
      mountPoints: [{ id: MOUNT_ID }],
      documents,
      blobs,
      ...overrides.data,
    },
  };
}

function characterRow(overrides: Record<string, unknown> = {}) {
  return {
    id: CHARACTER_ID,
    archivedAt: null,
    archiveFileId: null,
    archivedAvatarFileId: null,
    defaultImageId: AVATAR_LINK_ID,
    avatarOverrides: [{ imageId: OVERRIDE_LINK_ID }],
    characterDocumentMountPointId: MOUNT_ID,
    ...overrides,
  };
}

function setCharacter(overrides: Record<string, unknown> = {}) {
  const row = characterRow(overrides);
  mockFindById.mockResolvedValue(row as never);
  mockFindByIdRaw.mockResolvedValue(row as never);
}

/** The container of the current test. */
let repos: FakeRepositories;

function createDefaultMocks() {
  repos = useFakeRepositories({
    characters: {
      findById: mockFindById,
      findByIdRaw: mockFindByIdRaw,
      findArchiveHolder: mockFindArchiveHolder,
      update: mockUpdate,
    },
    memories: { findByCharacterId: mockMemoriesFindByCharacterId },
    chats: { findByCharacterId: mockFindChatsByCharacterId, setParticipantStatus: mockSetParticipantStatus },
    docMountDocuments: { findByMountPointId: mockDocsByMountPoint },
    docMountBlobs: { listByMountPoint: mockBlobsByMountPoint },
    docMountFileLinks: { findByMountPointId: mockLinksByMountPoint, deleteWithGC: mockDeleteWithGC },
    docMountChunks: { findByLinkId: mockChunksByLinkId },
    docMountFolders: { findByMountPointId: mockFoldersByMountPoint, delete: mockFolderDelete },
    embeddingStatus: { deleteByEntity: mockEmbeddingStatusDeleteByEntity },
    docMountPoints: { findById: mockMountPointFindById, refreshStats: mockRefreshStats },
    avatarTimeline: { findImageIdsForCharacter: mockTimelineImageIds },
    disguiseTimeline: { findPortraitImageIdsFor: mockDisguisePortraitIds },
  });
  mockTimelineImageIds.mockResolvedValue([] as never);
  mockDisguisePortraitIds.mockResolvedValue([] as never);

  // Link listing reads the mutable live view; deleteWithGC mutates it, so the
  // service's post-prune honesty re-listing sees what actually happened.
  liveLinks = defaultVaultLinks();

  // Live vault for bundle verification: the text documents and blobs of the
  // live view.
  mockDocsByMountPoint.mockImplementation(() =>
    Promise.resolve(liveLinks.filter((link) => !isBlobLink(link)).map(() => ({ fileType: 'markdown' })))
  );
  mockBlobsByMountPoint.mockImplementation(() =>
    Promise.resolve(liveLinks.filter(isBlobLink).map((link) => ({ id: `blob-${link.id}` })))
  );
  mockLinksByMountPoint.mockImplementation(() => Promise.resolve(liveLinks.slice()));
  mockDeleteWithGC.mockImplementation((linkId: unknown) => {
    liveLinks = liveLinks.filter((link) => link.id !== linkId);
    return Promise.resolve({ fileId: `file-of-${linkId}`, fileGC: true });
  });
  mockChunksByLinkId.mockImplementation((linkId: unknown) =>
    Promise.resolve([{ id: `chunk-${linkId}` }])
  );
  mockFoldersByMountPoint.mockResolvedValue([
    { id: 'folder-mail', path: 'Mail' },
    { id: 'folder-summaries', path: 'Conversation Summaries' },
    { id: 'folder-wardrobe', path: 'Wardrobe' },
    { id: 'folder-inventory', path: 'Inventory' },
    { id: 'folder-inventory-weapons', path: 'Inventory/Weapons' },
    { id: 'folder-inventory-empty', path: 'Inventory/Empty' },
    { id: 'folder-photos', path: 'photos' },
  ] as never);
  mockFolderDelete.mockResolvedValue(true as never);
  mockEmbeddingStatusDeleteByEntity.mockResolvedValue(1 as never);

  setCharacter();
  mockFindArchiveHolder.mockResolvedValue(null);
  mockUpdate.mockResolvedValue({ id: CHARACTER_ID } as never);
  mockMemoriesFindByCharacterId.mockResolvedValue([{ id: 'memory-1' }] as never);

  mockFindChatsByCharacterId.mockResolvedValue([] as never);
  mockSetParticipantStatus.mockResolvedValue({ id: 'chat-1' } as never);
  mockCreateNdjsonStream.mockReturnValue(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ ok: true })));
        controller.close();
      },
    })
  );
  // Made when the export is read, so it holds the vault as it is then.
  mockAssembleExportFromStream.mockImplementation(() => Promise.resolve(consistentBundle()));
  mockResolveArchivePassphrase.mockReturnValue('test-passphrase' as never);
  mockEncryptArchive.mockImplementation((plaintext: unknown) =>
    Buffer.concat([ENC_PREFIX, plaintext as Buffer])
  );
  mockDecryptArchive.mockImplementation((data: unknown) =>
    (data as Buffer).subarray(ENC_PREFIX.length)
  );
  mockRetireMemories.mockImplementation(async (ids: unknown) => ({ retired: (ids as string[]).length }));
  mockMemoryIndexReload.mockReset();

  // Rehydrate fixtures: an encrypted bundle on the shelf whose decrypted
  // plaintext matches the sidecar's recorded digest.
  placeBundle();
  mockIsEncryptedArchive.mockImplementation((data: unknown) =>
    (data as Buffer).subarray(0, ENC_PREFIX.length).equals(ENC_PREFIX)
  );
  mockExecuteImport.mockResolvedValue(successfulImportResult() as never);
  mockReindexLinks.mockResolvedValue(
    { processed: 3, succeeded: 3, failed: 0, skipped: 5, errors: [] } as never
  );
  mockEnqueueEmbeddingJobs.mockResolvedValue(3 as never);
  mockMountPointFindById.mockResolvedValue({ id: MOUNT_ID, enabled: true } as never);
  mockRefreshStats.mockResolvedValue(undefined as never);
}

/** Load the service with the default fixture already installed. */
function setup() {
  const loaded = loadArchiveService();
  createDefaultMocks();
  return loaded;
}

/**
 * Mark the fixture character as already archived (post-commit state). Under
 * prune-in-place the pointer, avatar and overrides all survive the commit.
 */
function markArchived(overrides: Record<string, unknown> = {}) {
  setCharacter({
    archivedAt: '2026-08-10T00:00:00.000Z',
    archiveFileId: ARCHIVE_ID,
    ...overrides,
  });
}

describe('archiveCharacter — bundle verification', () => {
  it('refuses to archive when the bundle is missing memories', async () => {
    const { archiveCharacter } = setup();
    mockMemoriesFindByCharacterId.mockResolvedValue([
      { id: 'memory-1' },
      { id: 'memory-2' },
    ] as never);

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/memory count mismatch/);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
  });

  it('refuses when the bundle carries fewer vault documents than the live vault', async () => {
    const { archiveCharacter } = setup();
    mockDocsByMountPoint.mockResolvedValue([
      { fileType: 'markdown' },
      { fileType: 'json' },
      { fileType: 'txt' },
    ] as never);

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(
      /vault document count mismatch/
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses when the bundle drops a vault blob', async () => {
    const { archiveCharacter } = setup();
    mockBlobsByMountPoint.mockResolvedValue([{ id: 'blob-1' }, { id: 'blob-2' }] as never);

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(
      /vault blob count mismatch/
    );
  });

  it('refuses when the footer under-reports what the bundle carries', async () => {
    const { archiveCharacter } = setup();
    mockAssembleExportFromStream.mockResolvedValue(
      consistentBundle({ counts: { documentStoreBlobs: 0 } }) as never
    );

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/footer count/);
  });

  it('refuses, and prunes nothing, when the bundle says that something was left out of it', async () => {
    const { archiveCharacter } = setup();
    const bundle = consistentBundle();
    mockAssembleExportFromStream.mockResolvedValue({
      ...bundle, manifest: { ...bundle.manifest, omitted: [{ kind: 'memory', count: 2, of: 'Ottoline' }] },
    } as never);

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/2 memories/);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
    expect(mockRetireMemories).not.toHaveBeenCalled();
  });

  it('refuses when the bundle holds the wrong character', async () => {
    const { archiveCharacter } = setup();
    mockAssembleExportFromStream.mockResolvedValue(
      consistentBundle({ data: { characters: [{ id: 'someone-else' }] } }) as never
    );

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/expected exactly/);
  });

  it('ignores the vault checks for a character that has none', async () => {
    const { archiveCharacter } = setup();
    setCharacter({
      defaultImageId: null,
      avatarOverrides: [],
      characterDocumentMountPointId: null,
    });
    mockAssembleExportFromStream.mockResolvedValue(
      consistentBundle({
        counts: { documentStores: 0, documentStoreDocuments: 0, documentStoreBlobs: 0 },
        data: { mountPoints: [], documents: [], blobs: [] },
      }) as never
    );

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.archived).toBe(true);
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
  });

  it('leaves no half a bundle when the disk fills up between its bytes and its sidecar', async () => {
    const { archiveCharacter } = setup();
    const rename = fs.promises.rename;
    let bytesWereThere = false;
    const disk = jest.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (path.basename(String(to)) !== 'bundle.json') return rename(from, to);
      bytesWereThere = fs.existsSync(path.join(path.dirname(String(to)), 'character-archive.qtap'));
      throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC', syscall: 'rename' });
    });

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow('ENOSPC');
    disk.mockRestore();

    expect(bytesWereThere).toBe(true);
    expect(writtenBundleIds()).toEqual([]);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('deletes the bundle it wrote when the tombstone commit fails', async () => {
    const { archiveCharacter } = setup();
    repos.failWrite('characters', 'update', 'SQLITE_BUSY');

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow('database is locked');

    // The bundle must not survive as an orphan on disk: bytes, sidecar and
    // directory all go.
    expect(writtenBundleIds()).toEqual([]);
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
  });
});

describe('archiveCharacter — the commit', () => {
  it('persists the encrypted bundle with the plaintext digest', async () => {
    const { archiveCharacter } = setup();
    const plaintext = Buffer.from(JSON.stringify({ ok: true }));

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.archived).toBe(true);
    // One bundle directory, named by the id the tombstone records.
    const written = writtenBundleIds();
    expect(written).toEqual([result.archiveFileId]);
    const id = written[0];
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    const sidecar = sidecarOnDisk(id);
    expect(sidecar).toMatchObject({ id, mimeType: 'application/octet-stream' });
    expect(sidecar.originalFilename).toMatch(/-character-archive\.qtap$/);

    // The sha256 is the PLAINTEXT digest (§4.2d step 1): it is what
    // rehydration verifies after decrypting, and a ciphertext digest would
    // change on every passphrase-change re-encryption while verifying nothing.
    const expectedSha = createHash('sha256').update(plaintext).digest('hex');
    expect(sidecar.sha256).toBe(expectedSha);

    // What lands on disk is the ciphertext (§4.2c), and `size` tracks it.
    const onDisk = fs.readFileSync(path.join(filesDir, id, 'character-archive.qtap'));
    expect(onDisk.subarray(0, ENC_PREFIX.length).equals(ENC_PREFIX)).toBe(true);
    expect(sidecar.size).toBe(plaintext.length + ENC_PREFIX.length);
    expect(onDisk.length).toBe(sidecar.size);
    expect(mockEncryptArchive).toHaveBeenCalledWith(expect.any(Buffer), 'test-passphrase');
    // Verification parsed the decrypted ciphertext, not the pre-encryption
    // buffer — the round trip is part of the hard gate.
    expect(mockDecryptArchive).toHaveBeenCalled();
  });

  it('keeps the vault pointer and the avatar fields through the commit', async () => {
    const { archiveCharacter } = setup();

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    // One write, the commit — the prune never touches the character row.
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    const commit = mockUpdate.mock.calls[0][1] as Record<string, unknown>;
    expect(commit).toMatchObject({
      archivedAt: expect.any(String),
      archiveFileId: result.archiveFileId,
      defaultPartnerId: null,
      defaultConnectionProfileId: null,
      defaultImageProfileId: null,
    });
    // The character's template preference is no longer a column (4.17).
    expect(commit).not.toHaveProperty('defaultRoleplayTemplateId');
    // The vault survives archiving (§4.2a); nulling the pointer is what used
    // to strand it. And the avatar ids point at blobs the prune keeps —
    // nulling them is what took the face off old messages.
    expect(commit).not.toHaveProperty('characterDocumentMountPointId');
    expect(commit).not.toHaveProperty('defaultImageId');
    expect(commit).not.toHaveProperty('avatarOverrides');
    // Retired by §4.2a: the avatar never leaves, so no thumbnail copy is made.
    expect(commit).not.toHaveProperty('archivedAvatarFileId');
  });

  it('parks chat seats at absent, recording each prior status and leaving removed seats alone', async () => {
    const { archiveCharacter } = setup();
    mockFindChatsByCharacterId.mockResolvedValue([
      {
        id: 'chat-1',
        participants: [
          { id: 'participant-1', characterId: CHARACTER_ID, type: 'CHARACTER' },
          { id: 'participant-2', characterId: 'character-2', type: 'CHARACTER' },
          { id: 'participant-3', characterId: CHARACTER_ID, type: 'NARRATOR' },
          { id: 'participant-silent', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'silent' },
          { id: 'participant-away', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent' },
          { id: 'participant-removed', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'removed' },
        ],
      },
      { id: 'chat-2', participants: [{ id: 'participant-4', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'active' }] },
    ] as never);

    await archiveCharacter('user-1', CHARACTER_ID);

    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'participant-1', 'absent', { archivedFromStatus: 'active' });
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'participant-silent', 'absent', { archivedFromStatus: 'silent' });
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'participant-away', 'absent', { archivedFromStatus: 'absent' });
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-2', 'participant-4', 'absent', { archivedFromStatus: 'active' });
    expect(mockSetParticipantStatus).toHaveBeenCalledTimes(4);
  });

  it('parks no seat when the tombstone commit fails', async () => {
    const { archiveCharacter } = setup();
    mockFindChatsByCharacterId.mockResolvedValue([
      { id: 'chat-1', participants: [{ id: 'participant-1', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'active' }] },
    ] as never);
    repos.failWrite('characters', 'update', 'SQLITE_BUSY');

    await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow('database is locked');

    expect(mockSetParticipantStatus).not.toHaveBeenCalled();
  });

  describe('an error after the write (L204)', () => {
    /** The row is written, and the read of the vault that follows it fails. */
    function commitThenThrow() {
      let committed: ReturnType<typeof characterRow> | null = null;
      mockFindArchiveHolder.mockImplementation(async (id: string) =>
        (committed && id === committed.archiveFileId ? { id: CHARACTER_ID, name: 'Wren Talloway' } : null));
      mockUpdate.mockImplementation(async (_id: string, patch: Record<string, unknown>) => {
        const row = characterRow(patch);
        mockFindByIdRaw.mockResolvedValue(row);
        committed = row;
        throw readError('doc_mount_points', 'SQLITE_IOERR');
      });
    }

    it('keeps the bundle the row names, and goes on with the archive', async () => {
      const { archiveCharacter } = setup();
      mockFindChatsByCharacterId.mockResolvedValue([
        { id: 'chat-1', participants: [{ id: 'participant-1', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'active' }] },
      ]);
      commitThenThrow();

      const result = await archiveCharacter('user-1', CHARACTER_ID);

      expect(writtenBundleIds()).toEqual([result.archiveFileId]);
      expect(result).toMatchObject({ archived: true, pruneComplete: true });
      expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'participant-1', 'absent', { archivedFromStatus: 'active' });
      expect(liveLinks.map((link) => link.id)).toEqual(KEPT_LINK_IDS);
    });

    it('keeps the bundle when it cannot be asked who holds it, and reports the first error', async () => {
      const { archiveCharacter } = setup();
      commitThenThrow();
      repos.failReads('characters', 'findArchiveHolder');

      await expect(archiveCharacter('user-1', CHARACTER_ID)).rejects.toThrow('Error reading doc_mount_points');

      expect(writtenBundleIds()).toHaveLength(1);
      // Nobody knows that the character is archived, so nothing is taken from it.
      expect(mockDeleteWithGC).not.toHaveBeenCalled();
      expect(mockRetireMemories).not.toHaveBeenCalled();
      expect(mockSetParticipantStatus).not.toHaveBeenCalled();
    });
  });
});

describe('archiveCharacter — the prune', () => {
  it('deletes everything outside the keep-set, through the GC delete path', async () => {
    const { archiveCharacter } = setup();

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    for (const doomedId of DOOMED_LINK_IDS) {
      expect(mockDeleteWithGC).toHaveBeenCalledWith(doomedId);
    }
    expect(mockDeleteWithGC).toHaveBeenCalledTimes(DOOMED_LINK_IDS.length);
    // The keep-set is never a candidate: managed documents, wardrobe content,
    // the avatar link and the override link all survive.
    for (const keptId of KEPT_LINK_IDS) {
      expect(mockDeleteWithGC).not.toHaveBeenCalledWith(keptId);
    }
    expect(liveLinks.map((link) => link.id).sort()).toEqual(KEPT_LINK_IDS.slice().sort());
  });

  it('keeps the images chats still draw: per-chat avatar timeline images and disguise ledger portraits', async () => {
    const { archiveCharacter } = setup();
    liveLinks = [
      ...defaultVaultLinks(),
      { id: 'link-old-chat-face', relativePath: 'photos/old-chat-face.webp', fileId: 'file-old-face' },
      { id: 'link-disguise-portrait', relativePath: 'Disguises/Masked Stranger.webp', fileId: 'file-disguise' },
      { id: 'link-disguise-spare', relativePath: 'Disguises/unused.webp', fileId: 'file-disguise-spare' },
    ];
    mockTimelineImageIds.mockResolvedValue(['link-old-chat-face'] as never);
    mockDisguisePortraitIds.mockResolvedValue(['link-disguise-portrait'] as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockTimelineImageIds).toHaveBeenCalledWith(CHARACTER_ID);
    expect(mockDisguisePortraitIds).toHaveBeenCalledWith(CHARACTER_ID, MOUNT_ID);
    expect(mockDeleteWithGC).not.toHaveBeenCalledWith('link-old-chat-face');
    expect(mockDeleteWithGC).not.toHaveBeenCalledWith('link-disguise-portrait');
    expect(mockDeleteWithGC).toHaveBeenCalledWith('link-disguise-spare');
  });

  it('retires the character-owned memories through the chokepoint and drops the cached index', async () => {
    const { archiveCharacter } = setup();

    await archiveCharacter('user-1', CHARACTER_ID);

    expect(mockRetireMemories).toHaveBeenCalledWith(['memory-1'], { reason: 'character-archive' });
    expect(mockMemoryIndexReload).toHaveBeenCalledWith(CHARACTER_ID);
  });

  it('sweeps the embedding_status rows of what it deleted, and nothing else', async () => {
    const { archiveCharacter } = setup();

    await archiveCharacter('user-1', CHARACTER_ID);

    // A memory's status rows go with it inside retireMemories (#702), never here.
    expect(mockRetireMemories).toHaveBeenCalledWith(['memory-1'], { reason: 'character-archive' });
    expect(mockEmbeddingStatusDeleteByEntity).not.toHaveBeenCalledWith('MEMORY', expect.anything());
    for (const doomedId of DOOMED_LINK_IDS) {
      expect(mockEmbeddingStatusDeleteByEntity).toHaveBeenCalledWith('MOUNT_CHUNK', `chunk-${doomedId}`);
    }
    // Surviving documents keep their chunks — and their status rows.
    for (const keptId of KEPT_LINK_IDS) {
      expect(mockEmbeddingStatusDeleteByEntity).not.toHaveBeenCalledWith(
        'MOUNT_CHUNK',
        `chunk-${keptId}`
      );
    }
  });

  it('removes emptied folders but keeps Wardrobe, Inventory and any folder sheltering kept content', async () => {
    const { archiveCharacter } = setup();

    await archiveCharacter('user-1', CHARACTER_ID);

    expect(mockFolderDelete).toHaveBeenCalledWith('folder-mail');
    expect(mockFolderDelete).toHaveBeenCalledWith('folder-summaries');
    // Wardrobe is in the keep-set explicitly; photos/ still holds the avatar.
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-wardrobe');
    // Inventory/ is kept whole (an archetype's dependents stay countable),
    // empty subfolders included.
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-inventory');
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-inventory-weapons');
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-inventory-empty');
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-photos');
  });

  it('keeps a memory written after the bundle was made, and retires only the bundled ones (#675)', async () => {
    const { archiveCharacter } = setup();
    // A memory extraction batch lands between the bundle and the prune.
    mockMemoriesFindByCharacterId
      .mockResolvedValueOnce([{ id: 'memory-1' }] as never)
      .mockResolvedValue([{ id: 'memory-1' }, { id: 'memory-late' }] as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockRetireMemories).toHaveBeenCalledWith(['memory-1'], { reason: 'character-archive' });
    expect(mockRetireMemories).not.toHaveBeenCalledWith(expect.arrayContaining(['memory-late']), expect.anything());
  });

  it('keeps a vault file written after the bundle was made (#675)', async () => {
    const { archiveCharacter } = setup();
    // A job writes into the vault while the tombstone commits.
    mockUpdate.mockImplementation(() => {
      liveLinks = [...liveLinks, { id: 'link-late-letter', relativePath: 'Mail/late-letter.md', fileId: 'file-late' }];
      return Promise.resolve({ id: CHARACTER_ID });
    });

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockDeleteWithGC).not.toHaveBeenCalledWith('link-late-letter');
    for (const doomedId of DOOMED_LINK_IDS) {
      expect(mockDeleteWithGC).toHaveBeenCalledWith(doomedId);
    }
    expect(liveLinks.map((link) => link.id)).toContain('link-late-letter');
    // Mail/ still shelters the late letter.
    expect(mockFolderDelete).not.toHaveBeenCalledWith('folder-mail');
  });

  it('reports pruneComplete: false when a doomed link survives the delete', async () => {
    const { archiveCharacter } = setup();
    // deleteWithGC swallows backend errors into a no-op — the honesty
    // re-listing has to catch the survivor.
    mockDeleteWithGC.mockImplementation((linkId: unknown) => {
      if (linkId === 'link-mail') return Promise.resolve({ fileId: null, fileGC: false });
      liveLinks = liveLinks.filter((link) => link.id !== linkId);
      return Promise.resolve({ fileId: `file-of-${linkId}`, fileGC: true });
    });

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.archived).toBe(true);
    expect(result.pruneComplete).toBe(false);
  });

  it('reports pruneComplete: false when memory deletion fails, without aborting the vault prune', async () => {
    const { archiveCharacter } = setup();
    mockRetireMemories.mockRejectedValue(new Error('retirement refused') as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(false);
    // One failing step must not abort the others.
    expect(mockDeleteWithGC).toHaveBeenCalledWith('link-mail');
  });

  it('reports pruneComplete: false when the memory index cache will not drop', async () => {
    const { archiveCharacter } = setup();
    mockMemoryIndexReload.mockImplementation(() => {
      throw new Error('no such store');
    });

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(false);
  });
});

describe('archiveCharacter — re-running after a failed prune', () => {
  it('finishes the prune instead of throwing', async () => {
    const { archiveCharacter } = setup();
    // The crash window: tombstone committed, prune unfinished.
    markArchived();

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.archived).toBe(true);
    expect(result.pruneComplete).toBe(true);
    expect(mockDeleteWithGC).toHaveBeenCalledWith('link-mail');
    // The bundle is never rewritten and the character row is never touched —
    // the prune has no finalization patch to apply.
    expect(writtenBundleIds()).toEqual([]);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(result.archiveFileId).toBe(ARCHIVE_ID);
  });

  it('is idempotent once the prune has already finished', async () => {
    const { archiveCharacter } = setup();
    markArchived();
    liveLinks = defaultVaultLinks().filter((link) => !DOOMED_LINK_IDS.includes(link.id));
    mockMemoriesFindByCharacterId.mockResolvedValue([] as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
    expect(mockRetireMemories).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('prunes only what the bundle on disk carries (#675)', async () => {
    const { archiveCharacter } = setup();
    markArchived();
    // The bundle as read back from disk carries memory-1 and the vault minus
    // a letter written since; the live rows hold both.
    mockAssembleExportFromStream.mockResolvedValue(consistentBundle() as never);
    liveLinks = [...liveLinks, { id: 'link-late-letter', relativePath: 'Mail/late-letter.md', fileId: 'file-late' }];
    mockMemoriesFindByCharacterId.mockResolvedValue([{ id: 'memory-1' }, { id: 'memory-late' }] as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockRetireMemories).toHaveBeenCalledWith(['memory-1'], { reason: 'character-archive' });
    expect(mockDeleteWithGC).toHaveBeenCalledWith('link-mail');
    expect(mockDeleteWithGC).not.toHaveBeenCalledWith('link-late-letter');
  });

  it('deletes nothing and reports pruneComplete: false when the bundle cannot be read back (#675)', async () => {
    const { archiveCharacter } = setup();
    markArchived();
    fs.rmSync(path.join(filesDir, ARCHIVE_ID), { recursive: true, force: true });

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(false);
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
    expect(mockRetireMemories).not.toHaveBeenCalled();
  });

  it('treats a pre-revision tombstone (vault already gone) as fully pruned', async () => {
    const { archiveCharacter } = setup();
    markArchived({ characterDocumentMountPointId: null });
    mockMemoriesFindByCharacterId.mockResolvedValue([] as never);

    const result = await archiveCharacter('user-1', CHARACTER_ID);

    expect(result.pruneComplete).toBe(true);
    expect(mockDeleteWithGC).not.toHaveBeenCalled();
    expect(mockFolderDelete).not.toHaveBeenCalled();
  });
});

/** Fixture state for a full rehydrate: archived character + valid bundle. */
function setupRehydrate() {
  const loaded = setup();
  markArchived();
  mockAssembleExportFromStream.mockResolvedValue(rehydratableBundle() as never);
  return loaded;
}

describe('rehydrateCharacter — the restore (§6)', () => {
  it('imports the bundle in skip-if-present mode, then clears the tombstone', async () => {
    const { rehydrateCharacter } = setupRehydrate();

    const result = await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(mockExecuteImport).toHaveBeenCalledWith(
      'user-1',
      rehydratableBundle(),
      expect.objectContaining({
        preserveIds: true,
        includeMemories: true,
        preserveIdsMode: {
          mode: 'skip-if-present',
          targetCharacterId: CHARACTER_ID,
          targetVaultMountPointId: MOUNT_ID,
        },
      })
    );

    // The §4.4 guard sanctions exactly { archivedAt: null }; the pointer
    // cleanup must ride a second patch on the now-live row.
    expect(mockUpdate).toHaveBeenNthCalledWith(1, CHARACTER_ID, { archivedAt: null });
    expect(mockUpdate).toHaveBeenNthCalledWith(2, CHARACTER_ID, { archiveFileId: null });

    // Restore before clear: a failure mid-import must leave the tombstone.
    const importOrder = mockExecuteImport.mock.invocationCallOrder[0];
    const clearOrder = mockUpdate.mock.invocationCallOrder[0];
    expect(importOrder).toBeLessThan(clearOrder);

    expect(result).toEqual({
      rehydrated: true,
      archived: false,
      archiveBundleFileId: ARCHIVE_ID,
      restored: { memories: 1, documents: 2, blobs: 1 },
      warnings: [],
    });
  });

  it('re-chunks and re-embeds the restored vault content', async () => {
    const { rehydrateCharacter } = setupRehydrate();

    await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(mockReindexLinks).toHaveBeenCalledWith({ id: MOUNT_ID, enabled: true }, {});
    expect(mockEnqueueEmbeddingJobs).toHaveBeenCalledWith(MOUNT_ID);
    expect(mockRefreshStats).toHaveBeenCalledWith(MOUNT_ID);
  });

  it('gives each parked seat back the status it held before the archive', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    mockFindChatsByCharacterId.mockResolvedValue([
      {
        id: 'chat-1',
        participants: [
          { id: 'seat-was-active', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent', archivedFromStatus: 'active' },
          { id: 'seat-was-silent', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent', archivedFromStatus: 'silent' },
          { id: 'seat-was-away', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent', archivedFromStatus: 'absent' },
          { id: 'seat-legacy', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent' },
          { id: 'seat-removed', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'removed' },
          { id: 'seat-removed-since', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'removed', archivedFromStatus: 'active' },
          { id: 'seat-other', characterId: 'someone-else', type: 'CHARACTER', status: 'absent' },
          { id: 'seat-user', characterId: CHARACTER_ID, type: 'USER', status: 'absent' },
        ],
      },
    ] as never);

    await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'seat-was-active', 'active', { archivedFromStatus: null });
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'seat-was-silent', 'silent', { archivedFromStatus: null });
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'seat-was-away', 'absent', { archivedFromStatus: null });
    // An archive made before seats recorded their status: back to active, as before.
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'seat-legacy', 'active', { archivedFromStatus: null });
    // Removed while archived: stays removed, the record is cleared.
    expect(mockSetParticipantStatus).toHaveBeenCalledWith('chat-1', 'seat-removed-since', 'removed', { archivedFromStatus: null });
    expect(mockSetParticipantStatus).toHaveBeenCalledTimes(5);
  });

  it('passes a plaintext pre-encryption bundle straight through', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    placeBundle(BUNDLE_PLAINTEXT);

    const result = await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(mockDecryptArchive).not.toHaveBeenCalled();
    expect(result.rehydrated).toBe(true);
  });

  it('nulls a pre-revision avatar thumbnail column (its file is a stray since 4.17)', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    markArchived({ archivedAvatarFileId: 'thumb-1' });

    await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(mockUpdate).toHaveBeenNthCalledWith(2, CHARACTER_ID, {
      archiveFileId: null,
      archivedAvatarFileId: null,
    });
  });

  it('clears the flag on a tombstone that has no bundle, without importing', async () => {
    const { rehydrateCharacter } = setup();
    markArchived({ archiveFileId: null });

    const result = await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(result).toEqual({
      rehydrated: true,
      archived: false,
      archiveBundleFileId: null,
      warnings: [],
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate).toHaveBeenCalledWith(CHARACTER_ID, { archivedAt: null });
    expect(mockExecuteImport).not.toHaveBeenCalled();
  });
});

describe('archive then rehydrate — chat seats round-trip', () => {
  it('every seat ends with the status it had before the archive', async () => {
    const { archiveCharacter, rehydrateCharacter } = setup();
    const NOW = '2026-01-01T00:00:00.000Z';
    const seats: Array<Record<string, unknown>> = [
      { id: 'seat-active', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'active', removedAt: null },
      { id: 'seat-silent', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'silent', removedAt: null },
      { id: 'seat-away', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'absent', removedAt: null },
      { id: 'seat-removed', characterId: CHARACTER_ID, type: 'CHARACTER', status: 'removed', removedAt: NOW },
    ];
    const before = seats.map((seat) => ({ id: seat.id, status: seat.status, removedAt: seat.removedAt }));
    mockFindChatsByCharacterId.mockImplementation(async () => [{ id: 'chat-1', participants: seats.map((seat) => ({ ...seat })) }]);
    // The repository's rule, in miniature: status, removedAt, and the optional record.
    mockSetParticipantStatus.mockImplementation(async (...args: unknown[]) => {
      const [, participantId, status, options] = args as [string, string, string, { archivedFromStatus?: string | null } | undefined];
      const seat = seats.find((s) => s.id === participantId)!;
      seat.removedAt = status === 'removed' ? (seat.status === 'removed' ? seat.removedAt : 'later') : null;
      seat.status = status;
      if (options?.archivedFromStatus !== undefined) seat.archivedFromStatus = options.archivedFromStatus;
      return { chat: null, oldStatus: 'active' };
    });

    await archiveCharacter('user-1', CHARACTER_ID);
    expect(seats.map((seat) => seat.status)).toEqual(['absent', 'absent', 'absent', 'removed']);

    markArchived();
    mockAssembleExportFromStream.mockResolvedValue(rehydratableBundle() as never);
    await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(seats.map((seat) => ({ id: seat.id, status: seat.status, removedAt: seat.removedAt }))).toEqual(before);
    expect(seats.every((seat) => !seat.archivedFromStatus)).toBe(true);
  });
});

describe('rehydrateCharacter — failure leaves the character archived', () => {
  it('refuses when the bundle is missing from disk', async () => {
    const { rehydrateCharacter, CharacterRehydrationError } = setupRehydrate();
    fs.rmSync(path.join(filesDir, ARCHIVE_ID), { recursive: true, force: true });

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toBeInstanceOf(
      CharacterRehydrationError
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses when the bundle has no bundle.json sidecar', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    placeBundle(ENCRYPTED_BUNDLE, null);

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/bundle\.json/);
    expect(mockExecuteImport).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses when the decrypted plaintext does not match the recorded digest', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    placeBundle(ENCRYPTED_BUNDLE, { sha256: 'f'.repeat(64) });

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/digest/);
    expect(mockExecuteImport).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  // Bug 69: the file watcher used to overwrite the row's plaintext digest with
  // the digest of the encrypted bytes moments after the archive was written,
  // which made every later rehydrate refuse the bundle as corrupt. When the
  // recorded digest is EXACTLY the digest of the file as stored, the bundle is
  // intact and the row is the damaged part — repair it and carry on.
  it('rehydrates and repairs a sidecar whose digest was overwritten with the ciphertext digest', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    const ciphertextSha = createHash('sha256').update(ENCRYPTED_BUNDLE).digest('hex');
    placeBundle(ENCRYPTED_BUNDLE, { sha256: ciphertextSha });

    const result = await rehydrateCharacter('user-1', CHARACTER_ID);

    expect(result.rehydrated).toBe(true);
    expect(mockExecuteImport).toHaveBeenCalled();
    expect(sidecarOnDisk(ARCHIVE_ID).sha256).toBe(BUNDLE_SHA);
    expect(result.warnings.join(' ')).toMatch(/recorded digest/);
  });

  it('refuses a bundle written without preserveIds', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    mockAssembleExportFromStream.mockResolvedValue(
      rehydratableBundle({ manifest: { settings: { preserveIds: false } } }) as never
    );

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/preserveIds/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('refuses a bundle that carries a different character', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    mockAssembleExportFromStream.mockResolvedValue(
      rehydratableBundle({ data: { characters: [{ id: 'somebody-else' }] } }) as never
    );

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/does not carry/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('throws and stays archived when the import reports failure', async () => {
    const { rehydrateCharacter, CharacterRehydrationError } = setupRehydrate();
    mockExecuteImport.mockResolvedValue(
      successfulImportResult({ success: false, warnings: ['the vault said no'] }) as never
    );

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(/the vault said no/);
    await expect(
      rehydrateCharacter('user-1', CHARACTER_ID).catch((e) => e)
    ).resolves.toBeInstanceOf(CharacterRehydrationError);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('propagates a decryption failure before any write', async () => {
    const { rehydrateCharacter } = setupRehydrate();
    mockDecryptArchive.mockImplementation(() => {
      throw new Error('This archive predates your passphrase change');
    });

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow(
      /predates your passphrase change/
    );
    expect(mockExecuteImport).not.toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it('throws when the character is not archived', async () => {
    const { rehydrateCharacter } = setup();

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow('not archived');
  });

  it('throws when the character cannot be found', async () => {
    const { rehydrateCharacter } = setup();
    mockFindById.mockResolvedValue(null as never);

    await expect(rehydrateCharacter('user-1', CHARACTER_ID)).rejects.toThrow('not found');
  });
});
