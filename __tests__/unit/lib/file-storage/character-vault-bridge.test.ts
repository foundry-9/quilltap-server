/**
 * `getCharacterVaultStore` finds a character's vault through the owner → store
 * door (`resolveOwnerStore`), on the raw character read.
 *
 * It used the hydrated read, which throws when the vault overlay cannot be
 * read; the throw was swallowed into "has no linked database-backed vault"
 * although the pointer and the store were sound.
 */

import { getRepositories } from '@/lib/repositories/factory';

// jest.setup.ts mocks the bridge for every suite; this one tests it.
const { getCharacterVaultStore, writeCharacterAvatarToVault } = jest.requireActual(
  '@/lib/file-storage/character-vault-bridge',
) as typeof import('@/lib/file-storage/character-vault-bridge');

jest.mock('@/lib/mount-index/blob-transcode', () => ({
  transcodeToWebP: jest.fn(async () => ({ data: Buffer.from('webp'), storedMimeType: 'image/webp', sha256: 'c'.repeat(64) })),
}));
jest.mock('@/lib/mount-index/folder-paths', () => ({ ensureFolderPath: jest.fn(async () => 'folder-images') }));
jest.mock('@/lib/mount-index/db-store-events', () => ({ emitDocumentWritten: jest.fn() }));

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

const VAULT = { id: 'mp-vault', name: 'Ada Character Vault', mountType: 'database', storeType: 'character' };

function setUp(options: { character?: Record<string, unknown> | null; store?: Record<string, unknown> | null } = {}) {
  const character = options.character === undefined
    ? { id: 'char-1', userId: 'user-1', name: 'Ada', characterDocumentMountPointId: VAULT.id, archivedAt: null }
    : options.character;
  const repos = {
    characters: {
      findById: jest.fn(async () => { throw new Error('vault overlay unreadable'); }),
      findByIdRaw: jest.fn(async () => character),
    },
    docMountPoints: { findById: jest.fn(async () => (options.store === undefined ? VAULT : options.store)) },
  };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  return repos;
}

describe('getCharacterVaultStore', () => {
  it('finds the vault on the raw read when the hydrated one would throw', async () => {
    const repos = setUp();
    await expect(getCharacterVaultStore('char-1')).resolves.toEqual({ mountPointId: VAULT.id, mountPointName: VAULT.name });
    expect(repos.characters.findById).not.toHaveBeenCalled();
  });

  it('still finds an archived character\'s vault', async () => {
    setUp({ character: { id: 'char-1', userId: 'user-1', name: 'Ada', characterDocumentMountPointId: VAULT.id, archivedAt: '2026-11-01T00:00:00Z' } });
    await expect(getCharacterVaultStore('char-1')).resolves.toMatchObject({ mountPointId: VAULT.id });
  });

  it('answers null for a character with no vault, or a vault that is not a database-backed character store', async () => {
    setUp({ character: { id: 'char-1', userId: 'user-1', name: 'Ada', characterDocumentMountPointId: null } });
    await expect(getCharacterVaultStore('char-1')).resolves.toBeNull();

    setUp({ store: { ...VAULT, mountType: 'filesystem' } });
    await expect(getCharacterVaultStore('char-1')).resolves.toBeNull();

    setUp({ store: { ...VAULT, storeType: 'documents' } });
    await expect(getCharacterVaultStore('char-1')).resolves.toBeNull();
  });

  it('answers null for a character that is not there', async () => {
    setUp({ character: null });
    await expect(getCharacterVaultStore('char-1')).resolves.toBeNull();
  });
});

describe('writeCharacterAvatarToVault, the main avatar (refactor 4.17 Phase 7)', () => {
  it('writes the link meta and subjects beside the new main-avatar link, after the link', async () => {
    const repos = setUp() as Record<string, any>;
    const order: string[] = [];
    repos.characters.findByIdRaw.mockResolvedValue({ id: 'char-1', characterDocumentMountPointId: VAULT.id, archivedAt: null });
    repos.docMountFileLinks = {
      findByMountPointAndPath: jest.fn(async () => null),
      deleteWithGC: jest.fn(),
      linkBlobContent: jest.fn(async () => { order.push('link'); return { link: { id: 'link-main' }, blobId: 'blob-main' }; }),
    };
    repos.docMountPoints.refreshStats = jest.fn(async () => undefined);
    repos.docMountLinkMeta = { upsertLinkMeta: jest.fn(async () => { order.push('meta'); }) };
    const meta = { category: 'AVATAR' as const, source: 'UPLOADED' as const, tags: [] };

    const result = await writeCharacterAvatarToVault({
      characterId: 'char-1', kind: 'main', filename: 'ada.png', content: Buffer.from('png'), contentType: 'image/png',
      meta, subjects: ['00000000-0000-4000-8000-000000000001'],
    });

    expect(result.linkId).toBe('link-main');
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('link-main', {
      meta, subjects: ['00000000-0000-4000-8000-000000000001'],
    });
    expect(order).toEqual(['link', 'meta']);
  });

  it('writes no meta for a main avatar that carries none (start-up seeding, character create)', async () => {
    const repos = setUp() as Record<string, any>;
    repos.docMountFileLinks = {
      findByMountPointAndPath: jest.fn(async () => null),
      deleteWithGC: jest.fn(),
      linkBlobContent: jest.fn(async () => ({ link: { id: 'link-main' }, blobId: 'blob-main' })),
    };
    repos.docMountPoints.refreshStats = jest.fn(async () => undefined);
    repos.docMountLinkMeta = { upsertLinkMeta: jest.fn() };

    await writeCharacterAvatarToVault({ characterId: 'char-1', kind: 'main', filename: 'ada.png', content: Buffer.from('png'), contentType: 'image/png' });

    expect(repos.docMountLinkMeta.upsertLinkMeta).not.toHaveBeenCalled();
  });
});
