/**
 * What a restore and a `.qtap` import put right once the rows are in: the turn
 * queue and the cycle's order, which replaying the transcript empties, and the
 * Commonplace vault files, which the instance's own marker would call up to
 * date. A real instance.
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
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import {
  deleteInstanceSettingSync,
  readInstanceSettingTextSync,
  writeInstanceSettingTextSync,
} from '@/lib/instance-settings/raw-sync';
import { validateQtapExport } from '@/lib/validation/qtap-schema-validator';
import type { ChatMetadata } from '@/lib/schemas/types';

const FLAG = 'commonplace_mirrors_rewritten_v1';
const STRANGER = '99999999-9999-4999-8999-999999999999';

let instance: RealInstance;
const repos = () => getRepositories();

/** A chat of three seats who have all spoken, with a rotation still to run. */
async function makeChat(title: string): Promise<ChatMetadata> {
  const now = new Date().toISOString();
  const seats = [0, 1, 2].map((displayOrder) => {
    const id = crypto.randomUUID();
    return { id, type: 'CHARACTER', characterId: id, controlledBy: 'llm', status: 'active', isActive: true, displayOrder, createdAt: now, updatedAt: now };
  });
  const chat = await repos().chats.create({ title, participants: seats } as never);
  for (const seat of seats) {
    await repos().chats.addMessage(chat.id, {
      id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content: 'A line.', participantId: seat.id, attachments: [], createdAt: now,
    } as never);
  }
  const [a, b, c] = seats.map((seat) => seat.id);
  await repos().chats.update(chat.id, {
    turnQueue: JSON.stringify([c, STRANGER, a]),
    spokenThisCycleParticipantIds: JSON.stringify([b]),
    cycleOrderParticipantIds: JSON.stringify([c, a]),
  });
  return (await repos().chats.findById(chat.id))!;
}

/** The rotation as positions in the chat's own seat list, so remapped ids compare. */
function rotationOf(chat: ChatMetadata) {
  const seats = chat.participants.map((seat) => seat.id);
  const places = (stored: string) => (JSON.parse(stored) as string[]).map((id) => seats.indexOf(id));
  return {
    queue: places(chat.turnQueue),
    spoken: places(chat.spokenThisCycleParticipantIds),
    order: places(chat.cycleOrderParticipantIds),
  };
}
const EXPECTED = { queue: [2, 0], spoken: [1], order: [2, 0] };

const chatsTitled = async (title: string) => (await repos().chats.findAll()).filter((chat) => chat.title === title);

async function backUpThenRestore(mode: 'replace' | 'new-account', between: () => void = () => {}) {
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  between();
  try {
    return await restore(zipPath, { mode } as never);
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
}

async function exportChat(id: string): Promise<any> {
  return assembleExportFromStream((async function* () {
    const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
}

beforeAll(async () => { instance = await startRealInstance('restore-turn-rotation'); }, 240_000);
afterAll(async () => {
  await rewriteCommonplaceMirrorsOnce();
  await instance?.stop();
});

describe('the turn rotation comes back', () => {
  it('in a Replace restore', async () => {
    const original = await makeChat('Replaced');
    await backUpThenRestore('replace');
    const [restored, ...rest] = await chatsTitled('Replaced');
    expect(rest).toHaveLength(0);
    expect(restored.id).toBe(original.id);
    expect(restored.updatedAt).toBe(original.updatedAt);
    expect(rotationOf(restored)).toEqual(EXPECTED);
  }, 240_000);

  it('in a restore as new data, under the new seats\' ids', async () => {
    const original = await makeChat('Beside');
    await backUpThenRestore('new-account');
    const copy = (await chatsTitled('Beside')).find((chat) => chat.id !== original.id)!;
    expect(copy.participants[0].id).not.toBe(original.participants[0].id);
    expect(rotationOf(copy)).toEqual(EXPECTED);
  }, 240_000);

  it.each(['overwrite', 'duplicate'] as const)('in a .qtap import (%s)', async (conflictStrategy) => {
    const title = `Carried ${conflictStrategy}`;
    const original = await makeChat(title);
    const file = await exportChat(original.id);
    expect(validateQtapExport(file).errors.filter((error) => /turnQueue|CycleParticipantIds|cycleOrder/.test(error))).toEqual([]);
    const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);
    expect(result.imported.chats).toBe(1);
    const [imported] = await chatsTitled(conflictStrategy === 'duplicate' ? `${title} (imported)` : title);
    expect(rotationOf(imported)).toEqual(EXPECTED);
  }, 240_000);

  it('is worked out from the messages when the file does not carry it', async () => {
    const original = await makeChat('Older file');
    const file = await exportChat(original.id);
    for (const key of ['turnQueue', 'spokenThisCycleParticipantIds', 'cycleOrderParticipantIds']) delete file.data.chats[0][key];
    await repos().chats.delete(original.id);
    await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'skip', includeMemories: false, includeRelatedEntities: false } as any);
    const [imported] = await chatsTitled('Older file');
    expect(rotationOf(imported)).toMatchObject({ queue: [], order: [] });
  }, 240_000);
});

describe('the Commonplace vault files', () => {
  const STALE = 'An out-of-date copy.';
  const DIGEST = 'Barnaby mends clocks.';

  /** A character holding a digest about another, whose vault file is out of date. */
  async function staleMirror(): Promise<string> {
    const holder = await repos().characters.create({ name: `Ottoline ${crypto.randomUUID().slice(0, 8)}` } as never);
    const subject = await repos().characters.create({ name: 'Barnaby' } as never);
    await repos().memories.create({
      characterId: holder.id, aboutCharacterId: subject.id, content: DIGEST, summary: DIGEST, keywords: [], tags: [],
      importance: 0.6, reinforcedImportance: 0.6, source: 'CONSOLIDATED', embedding: new Float32Array([1, 0, 0]),
    } as never);
    const mount = (await repos().characters.findByIdRaw(holder.id))!.characterDocumentMountPointId!;
    await writeDatabaseDocument(mount, 'Commonplace/Barnaby.md', STALE);
    return holder.name;
  }

  /** Barnaby's file in the vault of every character of that name: the original, and a restored copy. */
  async function mirrorsOf(name: string): Promise<Array<string | null>> {
    const holders = (await repos().characters.findAllRaw()).filter((row) => row.name === name);
    return Promise.all(holders.map((row) => readDatabaseDocumentIfExists(row.characterDocumentMountPointId!, 'Commonplace/Barnaby.md')));
  }

  it.each([['replace', 1], ['new-account', 2]] as const)('are rewritten after a backup without the marker (%s), with no restart', async (mode, holders) => {
    deleteInstanceSettingSync(FLAG);
    const name = await staleMirror();
    await backUpThenRestore(mode, () => { writeInstanceSettingTextSync(FLAG, 'true'); });
    // Passes run one at a time: this one waits for the restore's, and finds nothing left to do.
    expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
    expect(await mirrorsOf(name)).toEqual(Array(holders).fill(expect.stringContaining(DIGEST)));
  }, 240_000);

  it('are left alone when the backup carries the marker', async () => {
    writeInstanceSettingTextSync(FLAG, 'true');
    const name = await staleMirror();
    await backUpThenRestore('replace');
    expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
    expect(await mirrorsOf(name)).toEqual([expect.stringContaining(STALE)]);
  }, 240_000);

  it('do not take the marker of the backup in a restore as new data', async () => {
    writeInstanceSettingTextSync(FLAG, 'true');
    await backUpThenRestore('new-account', () => { deleteInstanceSettingSync(FLAG); });
    expect(readInstanceSettingTextSync(FLAG)).toBeNull();
  }, 240_000);
});
