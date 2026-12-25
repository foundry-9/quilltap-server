/**
 * A maintenance job's digests reach the vault. The job child sends its
 * consolidation plan to the parent over host-RPC, so nothing about it is in the
 * job's buffered writes; the parent mirrors what it has just written. And the
 * one-time start-up rewrite, for instances whose files were missed.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/embedding/vector-store');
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { dispatchHostRpc } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { planConsolidationWrites } from '@/lib/memory/consolidation-plan';
import { readInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';

const FLAG = 'commonplace_mirrors_rewritten_v1';
const NOW = '2026-12-24T12:00:00.000Z';
let instance: RealInstance;
const repos = () => getRepositories();

const character = (name: string) => repos().characters.create({ name } as any);
const memory = (holder: string, about: string | null, content: string, extra: Record<string, unknown> = {}) =>
  repos().memories.create({
    characterId: holder, aboutCharacterId: about, content, summary: content, keywords: [], tags: [],
    importance: 0.6, reinforcedImportance: 0.6, source: 'AUTO', embedding: new Float32Array([1, 0, 0]), ...extra,
  } as any);
const file = async (holder: { id: string }, name: string) => {
  const mount = (await repos().characters.findByIdRaw(holder.id))!.characterDocumentMountPointId!;
  return readDatabaseDocumentIfExists(mount, `Commonplace/${name}.md`);
};

beforeAll(async () => { instance = await startRealInstance('commonplace-mirror'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('writes the subject\'s file when the parent applies a job\'s consolidation plan', async () => {
  const holder = await character('Wilhelmina');
  const subject = await character('Laurence');
  const members = [
    await memory(holder.id, subject.id, 'Laurence keeps the charts.'),
    await memory(holder.id, subject.id, 'Laurence keeps the charts dry.'),
  ];
  const plan = planConsolidationWrites({
    characterId: holder.id,
    clusters: [{
      aboutCharacterId: subject.id, clusterKind: 'semantic', existingDigest: null, members,
      digests: [{
        content: 'Laurence keeps the charts, and keeps them dry.', summary: 'Laurence and the charts',
        keywords: ['charts'], importance: 0.7, kind: 'semantic', memberIds: members.map((m) => m.id),
      }],
      keepStandalone: [], contradictions: [], resolvedIds: [], embeddings: [new Float32Array([0, 1, 0])],
    } as any],
    rowIndex: new Map(members.map((m) => [m.id, { id: m.id, relatedMemoryIds: [] }])),
    nowIso: NOW,
    newId: () => crypto.randomUUID(),
  });

  const answer = await dispatchHostRpc({
    type: 'host-rpc', requestId: 'r1', method: 'applyConsolidation',
    args: [{ characterId: holder.id, plan, extraConsidered: [], nowIso: NOW }],
  });

  expect(answer).toMatchObject({ ok: true, result: { landedClusters: [0] } });
  expect(await file(holder, 'Laurence')).toContain('Laurence keeps the charts, and keeps them dry.');
});

it('rewrites every bucket once at start-up, then does nothing', async () => {
  const holder = await character('Ottoline');
  const subject = await character('Barnaby');
  await memory(holder.id, subject.id, 'Barnaby mends clocks.', { source: 'CONSOLIDATED' });
  await memory(holder.id, holder.id, 'I sleep badly in summer.', { source: 'CONSOLIDATED' });
  const mount = (await repos().characters.findByIdRaw(holder.id))!.characterDocumentMountPointId!;
  await writeDatabaseDocument(mount, 'Commonplace/Barnaby.md', 'An out-of-date copy.');

  const first = await rewriteCommonplaceMirrorsOnce();
  expect(first).toMatchObject({ alreadyDone: false, failed: 0 });
  expect(await file(holder, 'Barnaby')).toContain('Barnaby mends clocks.');
  expect(await file(holder, 'Self')).toContain('I sleep badly in summer.');
  expect(readInstanceSettingTextSync(FLAG)).toBe('true');

  await writeDatabaseDocument(mount, 'Commonplace/Barnaby.md', 'Edited since.');
  expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true, written: 0 });
  expect(await file(holder, 'Barnaby')).toContain('Edited since.');
});
