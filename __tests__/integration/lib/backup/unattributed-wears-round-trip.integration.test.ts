/**
 * A wear whose wearer or chat is not recorded is read by the wear ledger's
 * `findAll`, and so comes back from a backup (refactor 5.1, S3.P11). The
 * collection handed a NULL on as `undefined`, which the row's schema refuses,
 * so each of those rows was left out of the backup with a line in the log.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');
// No real job child runs what the restore queues.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import type { WardrobeWearStatsRow } from '@/lib/schemas/wardrobe-wear.types';

const AT = '2026-05-04T10:00:00.000Z';

const wear = (wearerCharacterId: string | null, lastWornChatId: string | null): WardrobeWearStatsRow => ({
  id: crypto.randomUUID(), itemId: crypto.randomUUID(), wearerCharacterId, wearCount: 3,
  firstWornAt: AT, lastWornAt: AT, lastWornChatId, createdAt: AT, updatedAt: AT,
});
const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
const rows = [
  wear(crypto.randomUUID(), crypto.randomUUID()),
  wear(null, crypto.randomUUID()),
  wear(crypto.randomUUID(), null),
].sort(byId);

let instance: RealInstance;
beforeAll(async () => {
  instance = await startRealInstance('qt-unattributed-wears', { template: true });
  await getRepositories().wardrobeWear.upsertRows(rows);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

it('every wear is read, the ones with no wearer or no chat included', async () => {
  expect((await getRepositories().wardrobeWear.findAll()).sort(byId)).toEqual(rows);
});

it('every wear comes back from a backup', async () => {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try {
    await restore(zipPath, { mode: 'replace' });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
  const restored = getRawDatabase()!
    .prepare('SELECT id, wearerCharacterId, lastWornChatId FROM wardrobe_wear_stats ORDER BY id').all();
  expect(restored).toEqual(rows.map(({ id, wearerCharacterId, lastWornChatId }) => ({ id, wearerCharacterId, lastWornChatId })));
}, 240_000);
