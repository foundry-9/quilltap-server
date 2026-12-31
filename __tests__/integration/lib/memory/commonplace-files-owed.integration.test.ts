/**
 * A digest that changed leaves its `Commonplace/` file owed until the file is
 * written, whoever changed it: a file that could not be written, or removed, is
 * seen to by the next start (refactor 5.1, S14.P30, L419). The repair of woken
 * memories has its own cases in `repair-woken-memories.integration.test.ts`.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

// Real, but a test can make one write or one removal fail.
jest.mock('@/lib/mount-index/database-store', () => {
  const real = jest.requireActual('@/lib/mount-index/database-store');
  return {
    ...real,
    writeDatabaseDocument: jest.fn(real.writeDatabaseDocument),
    deleteDatabaseDocumentIfExists: jest.fn(real.deleteDatabaseDocumentIfExists),
  };
});

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { dispatchHostRpcUnsafe } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { applyWritesUnsafe, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { importMemories } from '@/lib/import/quilltap-import/import-entities';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { admitPrepared } from '@/lib/memory/admission/admit';
import { updateMemory } from '@/lib/memory/admission/update-memory';
import { rewriteCommonplaceMirror } from '@/lib/memory/commonplace-mirror';
import { planConsolidationWrites } from '@/lib/memory/consolidation-plan';
import { retireMemories } from '@/lib/memory/retire';
import { deleteDatabaseDocumentIfExists, readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';

const NOW = '2026-12-24T12:00:00.000Z';
let instance: RealInstance;
let named = 0;
const repos = () => getRepositories();

const character = async (name: string) => (await repos().characters.create({ name: `${name} ${++named}` } as never)) as { id: string; name: string };
const memory = async (holder: string, about: string, content: string, source = 'CONSOLIDATED') => (await repos().memories.create({
  characterId: holder, aboutCharacterId: about, content, summary: content, keywords: [], tags: [], importance: 0.6,
  reinforcedImportance: 0.6, source, embedding: new Float32Array([1, 0, 0]),
} as never)) as { id: string };
const file = async (holder: { id: string }, about: { name: string }) => {
  const mount = (await repos().characters.findByIdRaw(holder.id))!.characterDocumentMountPointId!;
  return readDatabaseDocumentIfExists(mount, `Commonplace/${about.name}.md`);
};
/** A holder with one digest about somebody, and its file. */
async function digestWithFile(content = 'Mends clocks.') {
  const holder = await character('Wilhelmina');
  const about = await character('Barnaby');
  const digest = await memory(holder.id, about.id, content);
  expect(await rewriteCommonplaceMirror(holder.id, [about.id])).toEqual({ written: 1, failed: 0, waiting: 0 });
  return { holder, about, digest };
}
const failOneWrite = () => jest.mocked(writeDatabaseDocument).mockRejectedValueOnce(new Error('disk I/O error'));
const failOneRemoval = () => jest.mocked(deleteDatabaseDocumentIfExists).mockRejectedValueOnce(new Error('disk I/O error'));
const nextStart = () => rewriteCommonplaceMirrorsOnce();

beforeAll(async () => {
  instance = await startRealInstance('commonplace-owed');
  // The one-time pass over every file is long done.
  await nextStart();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

it('L419: a digest moved to another subject by hand: the new file is written and the old one removed', async () => {
  const { holder, about, digest } = await digestWithFile();
  const other = await character('Laurence');
  failOneWrite();
  failOneRemoval();

  expect(await updateMemory(holder.id, digest.id, { aboutCharacterId: other.id }, { userId: SINGLE_USER_ID })).toMatchObject({ ok: true });
  expect(await file(holder, other)).toBeNull();
  await nextStart();
  expect(await file(holder, other)).toContain('Mends clocks.');
  expect(await file(holder, about)).toBeNull();
});

it('L419: a digest edited while a longer round of writing goes on: the older text does not end up in its file', async () => {
  const { holder, about, digest } = await digestWithFile();
  const other = await character('Laurence');
  await memory(holder.id, other.id, 'Keeps the charts.');
  // The longer round has read the first subject, and stands at the second until the edit is through or waits for it.
  const { memories } = repos();
  const read = memories.findHotDigests.bind(memories);
  let edit: Promise<unknown> | undefined;
  const reads = jest.spyOn(memories, 'findHotDigests').mockImplementation(async (...args) => {
    if (args[1] === other.id && !edit) {
      edit = updateMemory(holder.id, digest.id, { content: 'Mends sails.', summary: 'Sails' }, { userId: SINGLE_USER_ID });
      await Promise.race([edit, new Promise((resolve) => setTimeout(resolve, 1_000))]);
      expect((await memories.findById(digest.id))?.content).toBe('Mends sails.');
    }
    return read(...args);
  });
  try {
    await rewriteCommonplaceMirror(holder.id, [about.id, other.id]);
    await edit;
  } finally {
    reads.mockRestore();
  }
  expect(await file(holder, about)).toContain('Mends sails.');
});

it('L419: the last digest about somebody, deleted: its file is removed though no digest leads to it', async () => {
  const { holder, about, digest } = await digestWithFile();
  failOneRemoval();

  expect(await retireMemories([digest.id], { reason: 'item-delete' })).toMatchObject({ retired: 1 });
  expect(await file(holder, about)).toContain('Mends clocks.');
  await nextStart();
  expect(await file(holder, about)).toBeNull();
});

it('L419: the same, deleted by a job', async () => {
  const { holder, about, digest } = await digestWithFile();
  failOneRemoval();

  await applyWritesUnsafe('job-1', [{ method: 'memories.bulkDeleteUnsafe', args: [holder.id, [digest.id]] }] as never, 'MEMORY_REGENERATE_CHAT');
  await settlePostCommitWork();
  expect(await file(holder, about)).toContain('Mends clocks.');
  await nextStart();
  expect(await file(holder, about)).toBeNull();
});

it('L419: a digest that maintenance made', async () => {
  const holder = await character('Wilhelmina');
  const about = await character('Laurence');
  const members = [
    await memory(holder.id, about.id, 'Keeps the charts.', 'AUTO'), await memory(holder.id, about.id, 'Keeps the charts dry.', 'AUTO'),
  ];
  const plan = planConsolidationWrites({
    characterId: holder.id,
    clusters: [{
      aboutCharacterId: about.id, clusterKind: 'semantic', existingDigest: null, members,
      digests: [{
        content: 'Keeps the charts, and keeps them dry.', summary: 'The charts', keywords: ['charts'], importance: 0.7,
        kind: 'semantic', memberIds: members.map((m) => m.id),
      }],
      keepStandalone: [], contradictions: [], resolvedIds: [], embeddings: [new Float32Array([0, 1, 0])],
    } as never],
    rowIndex: new Map(members.map((m) => [m.id, { id: m.id, relatedMemoryIds: [] }])),
    nowIso: NOW,
    newId: () => crypto.randomUUID(),
  });
  failOneWrite();

  expect(await dispatchHostRpcUnsafe({
    type: 'host-rpc', requestId: 'r1', method: 'applyConsolidation', args: [{ characterId: holder.id, plan, extraConsidered: [], nowIso: NOW }],
  })).toMatchObject({ ok: true, result: { landedClusters: [0] } });
  expect(await file(holder, about)).toBeNull();
  await nextStart();
  expect(await file(holder, about)).toContain('Keeps the charts, and keeps them dry.');
});

it('L419: a digest imported without the vault of its holder, who is here', async () => {
  const holder = await character('Wilhelmina');
  const about = await character('Barnaby');
  const warnings: string[] = [];
  const { imported } = await importMemories(
    [{
      id: crypto.randomUUID(), characterId: holder.id, aboutCharacterId: about.id, content: 'Mends clocks.', summary: 'Clocks', keywords: [], tags: [],
      importance: 0.6, source: 'CONSOLIDATED', relatedMemoryIds: [], createdAt: NOW, updatedAt: NOW,
    } as never],
    { conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: true } as never,
    createIdMappingState(), repos(), warnings,
  );
  expect({ imported, warnings }).toEqual({ imported: 1, warnings: [] });
  await nextStart();
  expect(await file(holder, about)).toContain('Mends clocks.');
});

describe('L419: a memory written by hand that a digest takes in', () => {
  // Close enough to be taken in, not close enough to be the same words.
  const admit = (holder: string, about: string) => admitPrepared({
    row: {
      characterId: holder, aboutCharacterId: about, content: 'Mends clocks in Trieste on Thursdays.', summary: 'Clocks in Trieste',
      source: 'MANUAL', importance: 0.6,
    },
    embedding: new Float32Array([0.87, Math.sqrt(1 - 0.87 ** 2), 0]),
    userId: SINGLE_USER_ID, embeddingAttempts: 1, notes: [],
  } as never);

  it('is in its file', async () => {
    const { holder, about } = await digestWithFile();
    expect(await admit(holder.id, about.id)).toMatchObject({ action: { kind: 'reinforce' } });
    expect(await file(holder, about)).toContain('Trieste');
  });

  it('is in its file after the next start, when the file could not be written', async () => {
    const { holder, about } = await digestWithFile();
    failOneWrite();
    await admit(holder.id, about.id);
    expect(await file(holder, about)).not.toContain('Trieste');
    await nextStart();
    expect(await file(holder, about)).toContain('Trieste');
  });
});
