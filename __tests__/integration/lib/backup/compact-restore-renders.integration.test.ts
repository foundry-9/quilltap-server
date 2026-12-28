/**
 * A compact backup carries no search data, so a restore of one queues the
 * chats to be indexed again (refactor 5.1, S14.P3). Before, they were missing
 * from conversation search until a turn, a restart or the daily sweep.
 * A real instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/character-vault-bridge');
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
// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { LANE_PRIORITY } from '@/lib/background-jobs/job-lanes';

let instance: RealInstance | undefined;
const chats = () => getRepositories().chats;
const renders = () =>
  getRawDatabase()!
    .prepare(`SELECT json_extract(payload, '$.chatId') AS chatId, priority FROM background_jobs WHERE type = 'CONVERSATION_RENDER'`)
    .all() as Array<{ chatId: string; priority: number }>;

beforeAll(async () => {
  instance = await startRealInstance('compact-restore-renders');
  for (const title of ['The Lamplighters', 'The Observatory']) {
    const { id } = await chats().create({ title } as never);
    await chats().addMessage(id, {
      id: crypto.randomUUID(), type: 'message', role: 'USER', content: 'Is that Saturn?', attachments: [], createdAt: '2026-05-10T20:00:00.000Z',
    } as never);
    await getRepositories().conversationChunks.upsert({
      chatId: id, interchangeIndex: 0, content: 'Is that Saturn?', participantNames: [], messageIds: [],
    } as never);
  }
  await chats().create({ title: 'Nothing said' } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

async function backUpThenRestore(mode: 'replace' | 'new-account', compact: boolean) {
  const { zipPath } = await createBackup(SINGLE_USER_ID, { compact });
  try {
    getRawDatabase()!.prepare(`DELETE FROM background_jobs`).run();
    return await restore(zipPath, { mode });
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

it.each(['new-account', 'replace'] as const)('L280: queues one render for each restored chat with lines (%s)', async (mode) => {
  const before = new Set((await chats().findAll()).map((chat) => chat.id));
  const summary = await backUpThenRestore(mode, true);

  const restored = (await chats().findAll())
    .filter((chat) => chat.title !== 'Nothing said' && (mode === 'replace' || !before.has(chat.id)));
  expect(restored.length).toBeGreaterThanOrEqual(2);
  const queued = renders();
  for (const chat of restored) {
    expect(queued.filter((job) => job.chatId === chat.id)).toEqual([{ chatId: chat.id, priority: LANE_PRIORITY.backfill }]);
  }
  const silent = (await chats().findAll()).filter((chat) => chat.title === 'Nothing said').map((chat) => chat.id);
  expect(queued.filter((job) => silent.includes(job.chatId))).toEqual([]);
  expect(summary.warnings.join(' ')).not.toContain('chats and stores are next touched');
}, 240_000);
