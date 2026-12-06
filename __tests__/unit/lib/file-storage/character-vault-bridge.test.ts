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
const { getCharacterVaultStore } = jest.requireActual(
  '@/lib/file-storage/character-vault-bridge',
) as typeof import('@/lib/file-storage/character-vault-bridge');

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
