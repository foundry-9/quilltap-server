/**
 * An arriving memory's chat, project and dates (refactor 5.1, S14.P1).
 *
 * A characters file carries memories without the chats and projects they name.
 * An id the import has no row for in the file still names something when the
 * row is here, and always does when a character is woken from its archive, so
 * it is cleared only when neither is true. A memory's dates are its own.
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

import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { memoryIndex } from '@/lib/memory/index-store';
import { seedInitialData } from '@/lib/startup/seed-initial-data';
import { handleImportExecute } from '@/lib/system-tools/import';

const CREATED = '2025-03-04T05:06:07.000Z';
const UPDATED = '2025-08-09T10:11:12.000Z';
const NOWHERE = '0b5f2a51-0000-4000-8000-00000000dead';

let instance: RealInstance | undefined;
const repos = () => getRepositories();

const importOptions = {
  conflictStrategy: 'skip' as const,
  includeMemories: true,
  includeRelatedEntities: false,
  dates: 'kept' as const,
};

async function exportOf(id: string) {
  return assembleExportFromStream((async function* () {
    const selection = { type: 'characters', scope: 'selected', selectedIds: [id], includeMemories: true } as const;
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
}

const makeCharacter = async (name: string) =>
  (await repos().characters.create({ name, description: 'Keeps the lamps.' } as never)).id;

/** A chat in a project, both real rows. */
async function makePlace(characterId: string) {
  const project = await repos().projects.create({ name: `The Lighthouse ${characterId.slice(0, 8)}` } as never);
  const chat = await repos().chats.create({
    title: 'The long watch',
    projectId: project.id,
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0,
      isActive: true, status: 'active', createdAt: CREATED, updatedAt: CREATED,
    }],
  } as never);
  return { chatId: chat.id, projectId: project.id };
}

const makeMemory = async (characterId: string, content: string, fields: Record<string, unknown>) =>
  (await repos().memories.create(
    {
      characterId, content, summary: content, keywords: [], tags: [], importance: 0.5,
      source: 'AUTO', relatedMemoryIds: [], ...fields,
    } as never,
    { createdAt: CREATED, updatedAt: UPDATED },
  )).id;

const anchorsOf = (characterId: string) =>
  getRawDatabase()!
    .prepare('SELECT id, content, aboutCharacterId, chatId, projectId, createdAt, updatedAt FROM memories WHERE characterId = ? ORDER BY content')
    .all(characterId) as Array<Record<string, string | null>>;

beforeAll(async () => { instance = await startRealInstance('wake-keeps-memories'); }, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

it('L266: a woken character has every memory with its chat, project, subject and dates', async () => {
  const wren = await makeCharacter('Wren Talloway');
  const away = await makeCharacter('Osric Pennyfeather');
  const place = await makePlace(wren);
  await makeMemory(wren, 'a. The lamp went out at two.', { ...place, aboutCharacterId: away });
  await makeMemory(wren, 'b. Likes the fog.', { chatId: null, projectId: null });
  // A chat that has since been deleted: the id is history, and a wake keeps it.
  await makeMemory(wren, 'c. A chat that is gone.', { chatId: NOWHERE, projectId: NOWHERE });
  const before = anchorsOf(wren);
  expect(before).toHaveLength(3);

  // The subject of a memory is asleep too: it is still who the memory is about.
  await archiveCharacter(SINGLE_USER_ID, away);
  expect((await archiveCharacter(SINGLE_USER_ID, wren)).pruneComplete).toBe(true);
  expect(anchorsOf(wren)).toEqual([]);

  await rehydrateCharacter(SINGLE_USER_ID, wren);
  expect(anchorsOf(wren)).toEqual(before);
});

it('L266: the vector a woken memory is then given does not date it anew', async () => {
  const sable = await makeCharacter('Sable Fenwick');
  const id = await makeMemory(sable, 'Salts the steps.', {});
  const vector = { id, embedding: new Float32Array([0.1, 0.2, 0.3]), tier: 'hot' as const };
  const { updatedAt } = (await memoryIndex.upsert(sable, [vector]))[0]!;
  expect(updatedAt).toBe(UPDATED);
  expect(anchorsOf(sable)).toMatchObject([{ createdAt: CREATED, updatedAt: UPDATED }]);
  expect((await repos().memories.findById(id))?.embedding).toHaveLength(3);

  // New text with its vector is an edit.
  await memoryIndex.upsert(sable, [{ ...vector, alongside: { content: 'Salts the steps at dusk.' } }]);
  expect(anchorsOf(sable)[0].updatedAt! > UPDATED).toBe(true);
});

it('a vector written alone never rewinds an edit saved after its row was read', async () => {
  const pell = await makeCharacter('Pell Harrowgate');
  const id = await makeMemory(pell, 'Oils the hinges.', {});
  const editedAt = '2026-01-02T03:04:05.000Z';
  const memories = repos().memories;
  const read = memories.findById.bind(memories);
  jest.spyOn(memories, 'findById').mockImplementationOnce(async (memoryId) => {
    const row = await read(memoryId);
    getRawDatabase()!.prepare('UPDATE memories SET content = ?, updatedAt = ? WHERE id = ?').run('Oils the hinges twice.', editedAt, id);
    return row;
  });

  await memories.updateForCharacter(pell, id, { embedding: new Float32Array([0.1, 0.2, 0.3]) });
  expect(anchorsOf(pell)).toMatchObject([{ content: 'Oils the hinges twice.', updatedAt: editedAt }]);
  expect((await read(id))?.embedding).toHaveLength(3);
});

it('L266: a characters file imported beside its chat and project keeps both', async () => {
  const tamsin = await makeCharacter('Tamsin Orrery');
  const place = await makePlace(tamsin);
  await makeMemory(tamsin, 'Counts the stairs.', place);
  const file = await exportOf(tamsin);

  const result = await executeImport(SINGLE_USER_ID, file, { ...importOptions, conflictStrategy: 'duplicate' });
  expect(result.imported.memories).toBe(1);
  const copy = result.importedCharacterIds.find((id) => id !== tamsin)!;
  expect(anchorsOf(copy)).toMatchObject([{ ...place, createdAt: CREATED, updatedAt: UPDATED }]);
});

it('a damaged project or subject row is still a row that is here', async () => {
  const ines = await makeCharacter('Ines Marlowe');
  const subject = await makeCharacter('Barnaby Thrupp');
  const place = await makePlace(ines);
  await makeMemory(ines, 'Waxes the floor.', { ...place, aboutCharacterId: subject });
  const file = await exportOf(ines);
  getRawDatabase()!.prepare('UPDATE projects SET name = ? WHERE id = ?').run('', place.projectId);
  getRawDatabase()!.prepare('UPDATE characters SET createdAt = ? WHERE id = ?').run('last Tuesday', subject);
  expect(await repos().characters.findByIdRaw(subject)).toBeNull();

  const result = await executeImport(SINGLE_USER_ID, file, { ...importOptions, conflictStrategy: 'duplicate' });
  const copy = result.importedCharacterIds.find((id) => id !== ines)!;
  expect(anchorsOf(copy)).toMatchObject([{ ...place, aboutCharacterId: subject }]);
});

it.each(['chats', 'projects', 'characters'] as const)(
  'a memory whose row in %s could not be looked up is reported, never imported without it',
  async (table) => {
    const hal = await makeCharacter('Hal Quillon');
    const subject = await makeCharacter('Dorcas Finch');
    await makeMemory(hal, 'a. Winds the clock.', { ...(await makePlace(hal)), aboutCharacterId: subject });
    await makeMemory(hal, 'b. Hums.', { chatId: null, projectId: null });
    const file = await exportOf(hal);
    // What the real read answers when the table cannot be read.
    jest.spyOn(repos()[table], 'findExistingIds').mockResolvedValue(null);

    const result = await executeImport(SINGLE_USER_ID, file, { ...importOptions, conflictStrategy: 'duplicate' });
    const copy = result.importedCharacterIds.find((id) => id !== hal)!;
    expect(anchorsOf(copy).map((row) => row.content)).toEqual(['b. Hums.']);
    expect(result.skipped.memories).toBe(1);
    expect(result.warnings.filter((w) => w.startsWith('Failed to import memory'))).toHaveLength(1);
  },
);

it('a memory whose file holds no usable date is dated now, not refused', async () => {
  const una = await makeCharacter('Una Briar');
  await makeMemory(una, 'Collects buttons.', {});
  const file = await exportOf(una);
  const [memory] = (file.data as { memories: Array<Record<string, unknown>> }).memories;
  memory.createdAt = 'last Tuesday';
  delete memory.updatedAt;

  const startedAt = new Date().toISOString();
  const result = await executeImport(SINGLE_USER_ID, file, { ...importOptions, conflictStrategy: 'duplicate' });
  const copy = result.importedCharacterIds.find((id) => id !== una)!;
  const [row] = anchorsOf(copy);
  expect(row.createdAt! >= startedAt && row.updatedAt! >= startedAt).toBe(true);
});

describe('on another instance', () => {
  let file: Awaited<ReturnType<typeof exportOf>>;

  beforeAll(async () => {
    const id = await makeCharacter('Corin Vale');
    await makeMemory(id, 'Mends nets.', await makePlace(id));
    file = await exportOf(id);
    await instance?.stop();
    instance = await startRealInstance('wake-keeps-memories-elsewhere');
  }, 240_000);

  it('dates the memories of the sample characters now', async () => {
    const startedAt = new Date().toISOString();
    await seedInitialData();
    const rows = getRawDatabase()!.prepare('SELECT createdAt, updatedAt FROM memories').all() as Array<Record<string, string>>;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.createdAt >= startedAt).toBe(true);
      expect(row.updatedAt >= startedAt).toBe(true);
    }
  });

  it('clears a chat and a project that name nothing here, and keeps the dates (through the import tool)', async () => {
    const response = await handleImportExecute(
      new Request('http://localhost/api/v1/system/tools?action=import-execute', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ exportData: file, options: { conflictStrategy: 'skip', importMemories: true } }),
      }),
      { user: { id: SINGLE_USER_ID } } as never,
    );
    const { importedCharacterIds } = await response.json();
    expect(anchorsOf(importedCharacterIds[0])).toMatchObject([
      { content: 'Mends nets.', chatId: null, projectId: null, createdAt: CREATED, updatedAt: UPDATED },
    ]);
  });
});
