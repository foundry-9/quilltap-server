/**
 * @jest-environment node
 *
 * A character whose vault cannot be read still owns its memories
 * (refactor-4-17-data-model-leftovers Phase 8, decision of 2026-12-09).
 *
 * Backup, the delete passes and import enumerate characters as raw rows
 * (`readOwnedCharacters`, `findByIdRaw`), so a character whose vault cannot be
 * read is among them. The retired per-user scoped container then re-read the
 * character through the vault overlay before touching its memories, which
 * throws for such a character: a backup, a replace-mode restore's delete pass
 * and Delete All failed outright, and its memories failed to import. The base
 * memory methods used since Phase 8 never read the vault. Each case here
 * failed before Phase 8.
 *
 * The vault is made unreadable as a broken pointer is in the field: the
 * character's row names a store the mount index does not have.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { createBackup } from '@/lib/backup/backup-service';
import { deleteUserData, previewDeleteAllUserData } from '@/lib/backup/restore/delete-service';
import { importMemories } from '@/lib/import/quilltap-import/import-entities';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import type { Memory } from '@/lib/schemas/types';

const U = SINGLE_USER_ID;
/** A store id the mount index has never held. */
const MISSING_STORE_ID = '7a1d0c55-0000-4000-8000-00000000beef';

let instance: RealInstance;
let characterId: string;
let memoryId: string;

beforeAll(async () => {
  instance = await startRealInstance('qt-unreadable-vault');
  const repos = getRepositories();
  const character = await repos.characters.create({
    userId: U,
    name: 'Clementine Ashdown',
    description: 'A bookbinder who repairs spines by lamplight.',
  } as never);
  characterId = character.id;
  const memory = await repos.memories.create({
    characterId,
    content: 'Keeps a spare awl in the teapot.',
    summary: 'The awl in the teapot',
    keywords: ['awl'],
    tags: [],
    importance: 0.5,
    source: 'MANUAL',
  } as never);
  memoryId = memory.id;

  requireMainDb('unreadable-vault test')
    .prepare('UPDATE "characters" SET "characterDocumentMountPointId" = ? WHERE "id" = ?')
    .run(MISSING_STORE_ID, characterId);
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

describe('a character whose vault cannot be read', () => {
  it('cannot be read through the vault overlay (the precondition)', async () => {
    await expect(getRepositories().characters.findById(characterId)).rejects.toThrow();
    expect((await getRepositories().characters.findByIdRaw(characterId))?.id).toBe(characterId);
  });

  it('is backed up with its memories', async () => {
    const { zipPath, manifest } = await createBackup(U);
    fs.rmSync(zipPath, { force: true });
    expect(manifest.counts.characters).toBe(1);
    expect(manifest.counts.memories).toBe(1);
  });

  it('has its memories counted by the Delete All preview', async () => {
    const summary = await previewDeleteAllUserData(U);
    expect(summary.characters).toBe(1);
    expect(summary.memories).toBe(1);
  });

  it('has a bundled memory imported onto it', async () => {
    const warnings: string[] = [];
    const bundled = {
      id: '5b6c7d8e-0000-4000-8000-0000000000aa',
      characterId,
      aboutCharacterId: null,
      chatId: null,
      projectId: null,
      content: 'Sews signatures with linen thread only.',
      summary: 'Linen thread',
      keywords: [],
      tags: [],
      importance: 0.5,
      source: 'MANUAL',
      relatedMemoryIds: [],
      createdAt: '2026-11-02T09:00:00.000Z',
      updatedAt: '2026-11-02T09:00:00.000Z',
    } as unknown as Memory;
    const result = await importMemories(
      U,
      [bundled],
      { conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: true } as never,
      createIdMappingState(),
      getRepositories(),
      warnings,
    );
    expect(warnings).toEqual([]);
    expect(result.imported).toBe(1);
    const owned = await getRepositories().memories.findByCharacterId(characterId);
    expect(owned.map((m) => m.content)).toContain('Sews signatures with linen thread only.');
  });

  it('has its memories deleted by a replace-mode restore\'s delete pass', async () => {
    await deleteUserData(U);
    expect(await getRepositories().memories.findById(memoryId)).toBeNull();
    expect(await getRepositories().memories.findByCharacterId(characterId)).toEqual([]);
  });
});
