/**
 * Which stores a whole-library search covers
 * (`lib/mount-index/searchable-stores.ts`): every enabled store, less the
 * vaults of archived characters, failing closed. The keyword search, the `#`
 * document menu and semantic search all ask here; semantic search used to
 * search every enabled store, archived vaults included.
 */

import { resolveSearchableStores } from '@/lib/mount-index/searchable-stores';
import { getRepositories } from '@/lib/repositories/factory';
import { getArchivedCharacterVaultMountPointIds } from '@/lib/mount-index/character-vault';
import { searchDocumentChunks } from '@/lib/mount-index/document-search';
import { getChunksForMountPoints } from '@/lib/mount-index/mount-chunk-cache';
import { enabledStores } from '../../../helpers/enabled-stores';

jest.mock('@/lib/logging/create-logger', () => {
  const quiet = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() });
  return { createServiceLogger: jest.fn(quiet), createLogger: jest.fn(quiet) };
});
jest.mock('@/lib/mount-index/character-vault', () => ({
  getArchivedCharacterVaultMountPointIds: jest.fn(),
}));
jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  getChunksForMountPoints: jest.fn(async () => []),
}));
jest.mock('@/lib/embedding/embedding-service', () => ({
  cosineSimilarity: jest.fn(() => 0),
  assertEmbeddingDimensionsMatch: jest.fn(),
}));

const STORES = [
  { id: 'lore', name: 'Lore', storeType: 'documents' },
  { id: 'vault-live', name: 'Friday Character Vault', storeType: 'character' },
  { id: 'vault-archived', name: 'Old Hand Character Vault', storeType: 'character' },
];

const ids = (found: { stores: Array<{ id: string }> }) => found.stores.map(s => s.id);

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getRepositories).mockReturnValue({
    docMountPoints: { ...enabledStores(jest.fn(async () => STORES)) },
  } as never);
  jest.mocked(getArchivedCharacterVaultMountPointIds).mockResolvedValue(['vault-archived']);
});

describe('resolveSearchableStores', () => {
  it('covers every enabled store but the vaults of archived characters', async () => {
    const found = await resolveSearchableStores();

    expect(ids(found)).toEqual(['lore', 'vault-live']);
    expect(found).toMatchObject({ enabledCount: 3, excludedCount: 1 });
  });

  it('searches no character vault at all when the archived ones cannot be told apart', async () => {
    jest.mocked(getArchivedCharacterVaultMountPointIds).mockRejectedValue(new Error('characters unreadable'));

    const covered = await resolveSearchableStores();
    expect(ids(covered)).toEqual(['lore']);
    expect(covered.vaultsUnread).toBe(true);
  });

  it('narrows to the stores asked for, still less the archived vaults', async () => {
    expect(ids(await resolveSearchableStores({ only: ['vault-live', 'vault-archived'] }))).toEqual(['vault-live']);
    // An empty list is "no narrowing", not "nothing".
    expect(ids(await resolveSearchableStores({ only: [] }))).toEqual(['lore', 'vault-live']);
  });

  it('leaves out the stores the caller excludes', async () => {
    expect(ids(await resolveSearchableStores({ exclude: ['lore'] }))).toEqual(['vault-live']);
  });
});

describe('semantic search with no scope given', () => {
  it('searches the same stores, so an archived vault is not among them', async () => {
    await searchDocumentChunks(new Float32Array([1, 0, 0]));

    expect(getChunksForMountPoints).toHaveBeenCalledWith(['lore', 'vault-live']);
  });

  it('searches exactly the stores it is given when it is given some', async () => {
    await searchDocumentChunks(new Float32Array([1, 0, 0]), { mountPointIds: ['vault-archived'] });

    expect(getChunksForMountPoints).toHaveBeenCalledWith(['vault-archived']);
  });
});
