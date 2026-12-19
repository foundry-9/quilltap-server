/**
 * The character cutover and a vault pointer the mount index does not hold.
 *
 * A character row can name a mount point that is gone: the vault was deleted
 * while the row stayed, or the main database and the mount index come from
 * different backups. Every write to such a vault fails on the mount point's
 * foreign key, which used to block the cutover and refuse the start. The row
 * still holds the character, so the cutover makes a new vault from it.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

const mockWarn = jest.fn();
const mockEnsureCharacterVault = jest.fn<(...a: any[]) => Promise<any>>();
const mockWriteManagedFields = jest.fn<(...a: any[]) => Promise<void>>();
const mockWriteDatabaseDocument = jest.fn<(...a: any[]) => Promise<void>>();
const mockReadDatabaseDocumentIfExists = jest.fn<(...a: any[]) => Promise<string | null>>();
const mockFindMountPointById = jest.fn<(id: string) => Promise<unknown>>();
const mockFindLinks = jest.fn<(id: string) => Promise<Array<{ relativePath: string; fileId: string }>>>();

jest.mock('../../../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn() },
}));
jest.mock('../../../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  getSQLiteDatabase: () => ({}),
  sqliteTableExists: () => true,
  getSQLiteTableColumns: () => [],
}));
jest.mock('../../../../../lib/paths', () => ({
  // This test file itself: any path that exists, so the vault listing reads the links.
  getMountIndexDatabasePath: () => __filename,
  getLLMLogsDatabasePath: () => __filename,
  getBackupsDir: () => __dirname,
}));
jest.mock('../../../../../lib/mount-index/character-vault', () => ({
  ensureCharacterVault: (...a: unknown[]) => mockEnsureCharacterVault(...a),
}));
jest.mock('../../../../../lib/wardrobe/vault-sync', () => ({ projectVaultWardrobe: jest.fn() }));
jest.mock('../../../../../lib/wardrobe/vault-readers', () => ({ readCharacterVaultWardrobe: async () => null }));
jest.mock('../../../../../migrations/lib/legacy-wardrobe-rows', () => ({ readLegacyWardrobeRows: () => [] }));
jest.mock('../../../../../lib/characters/vault/write', () => ({
  writeCharacterVaultManagedFields: (...a: unknown[]) => mockWriteManagedFields(...a),
}));
jest.mock('../../../../../lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountPoints: { findById: (id: string) => mockFindMountPointById(id) },
    docMountFileLinks: { findByMountPointId: (id: string) => mockFindLinks(id) },
    docMountDocuments: { findByFileId: async () => null },
  }),
}));
jest.mock('../../../../../lib/mount-index/database-store', () => ({
  writeDatabaseDocument: (...a: unknown[]) => mockWriteDatabaseDocument(...a),
  readDatabaseDocumentIfExists: (...a: unknown[]) => mockReadDatabaseDocumentIfExists(...a),
}));

const REQUIRED = [
  'properties.json',
  'identity.md',
  'description.md',
  'manifesto.md',
  'personality.md',
  'example-dialogues.md',
];
const fullVault = REQUIRED.map((relativePath, i) => ({ relativePath, fileId: `f${i}` }));

/** A pre-cutover row as the migration maps it, reading from its vault or not. */
function legacyCharacter(pointer: string | null, readsFromVault: boolean) {
  return {
    id: 'char-1',
    name: 'Marguerite',
    characterDocumentMountPointId: pointer,
    readPropertiesFromDocumentStore: readsFromVault ? 1 : 0,
    identity: 'A lighthouse keeper.',
    description: 'From the row.',
  } as any;
}

describe('cutover-characters-to-vault: a vault pointer the mount index does not hold', () => {
  let mod: typeof import('@/migrations/scripts/cutover-characters-to-vault');

  beforeEach(async () => {
    jest.clearAllMocks();
    mockFindLinks.mockResolvedValue(fullVault);
    mockReadDatabaseDocumentIfExists.mockResolvedValue(null);
    mockWriteManagedFields.mockResolvedValue(undefined);
    mockWriteDatabaseDocument.mockResolvedValue(undefined);
    mod = await import('@/migrations/scripts/cutover-characters-to-vault');
  });

  it('makes a new vault and fills it from the row', async () => {
    mockFindMountPointById.mockResolvedValue(null);
    mockEnsureCharacterVault.mockResolvedValue({ mountPointId: 'mp-new', created: true });

    const outcome = await mod.processOneCharacter(legacyCharacter('mp-gone', false));

    expect(outcome.action).toBe('vault-recreated');
    expect(outcome.vaultMountPointId).toBe('mp-new');
    // The stale pointer is not handed on: ensureCharacterVault trusts a pointer it is given.
    expect(mockEnsureCharacterVault).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'char-1', characterDocumentMountPointId: null }),
    );
    expect(mockWriteManagedFields).toHaveBeenCalledWith('mp-new', expect.anything());
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringMatching(/vault the mount index does not hold/),
      expect.objectContaining({ characterId: 'char-1', missingMountPointId: 'mp-gone' }),
    );
  });

  it('writes the whole row even for a character that was reading from the lost vault', async () => {
    mockFindMountPointById.mockResolvedValue(null);
    mockEnsureCharacterVault.mockResolvedValue({ mountPointId: 'mp-new', created: true });

    const outcome = await mod.processOneCharacter(legacyCharacter('mp-gone', true));

    // A gap fill would keep the fresh scaffold's blank files; the row is all there is.
    expect(outcome.action).toBe('vault-recreated');
    expect(outcome.flag).toBe(0);
    expect(mockWriteManagedFields).toHaveBeenCalledWith('mp-new', expect.anything());
    expect(mockReadDatabaseDocumentIfExists).not.toHaveBeenCalled();
  });

  it('keeps an adopted same-name vault authoritative for a character that read from its vault', async () => {
    mockFindMountPointById.mockResolvedValue(null);
    mockEnsureCharacterVault.mockResolvedValue({ mountPointId: 'mp-adopted', created: false, adopted: true });
    mockReadDatabaseDocumentIfExists.mockResolvedValue('kept');

    const outcome = await mod.processOneCharacter(legacyCharacter('mp-gone', true));

    expect(outcome.vaultMountPointId).toBe('mp-adopted');
    expect(outcome.flag).toBe(1);
    expect(outcome.blockedReason).toBeUndefined();
    expect(mockWriteManagedFields).not.toHaveBeenCalled();
  });

  it('leaves a vault that is there alone', async () => {
    mockFindMountPointById.mockResolvedValue({ id: 'mp-here' });

    const outcome = await mod.processOneCharacter(legacyCharacter('mp-here', false));

    expect(mockEnsureCharacterVault).not.toHaveBeenCalled();
    expect(outcome.vaultMountPointId).toBe('mp-here');
    expect(outcome.action).toBe('populated');
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it('blocks the character when the new vault cannot be made', async () => {
    mockFindMountPointById.mockResolvedValue(null);
    mockEnsureCharacterVault.mockRejectedValue(new Error('disk full'));

    const outcome = await mod.processOneCharacter(legacyCharacter('mp-gone', false));

    expect(outcome.action).toBe('blocked');
    expect(outcome.blockedReason).toMatch(/disk full/);
    expect(mockWriteManagedFields).not.toHaveBeenCalled();
  });
});

describe('censusVaultPointers', () => {
  let mod: typeof import('@/migrations/scripts/cutover-characters-to-vault');
  beforeEach(async () => {
    mod = await import('@/migrations/scripts/cutover-characters-to-vault');
  });

  it('counts the pointers the mount index holds and the ones it does not', () => {
    expect(mod.censusVaultPointers(['a', 'b', null, undefined, 'c'], ['a', 'c', 'z'])).toEqual({
      pointers: 3,
      present: 2,
      missing: 1,
    });
  });

  it('reports none present for a mount index that is not this database\'s', () => {
    expect(mod.censusVaultPointers(['a', 'b'], ['x', 'y'])).toEqual({ pointers: 2, present: 0, missing: 2 });
  });

  it('counts no pointers on an instance with no vaults yet', () => {
    expect(mod.censusVaultPointers([null, null], [])).toEqual({ pointers: 0, present: 0, missing: 0 });
  });
});
