/**
 * The running history and scene-close tables (4.19), through their
 * repositories on a real, fully migrated instance: `histories`,
 * `history_sweep_cursors`, `history_filings` and `chat_scene_closes`.
 *
 * What the unit suites mock away: the columns the migration creates take
 * every field the schemas write (JSON arrays, booleans, nullable ids), the
 * unique keys hold (one history per owner, General's included; one close per
 * `seq` in a chat), and each repository's reads keep their promises — sweep
 * candidates leave General out, cursors move only forward, closes come back
 * in `seq` order, and a discarded entry is no recent entry.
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
import type { HistoryFiling, HistoryOwnerKind } from '@/lib/schemas/history.types';

let instance: RealInstance;

beforeAll(async () => {
  instance = await startRealInstance('qt-history-tables');
}, 60_000);

afterAll(async () => {
  await instance?.stop();
});

const SWEEP_FROM = '2026-11-01T00:00:00.000Z';

function newHistory(ownerKind: HistoryOwnerKind, ownerId: string | null, sweepEnabled: boolean) {
  return () => ({
    ownerKind,
    ownerId,
    sweepEnabled,
    sourceProjectIds: [] as string[],
    sweepFrom: SWEEP_FROM,
    lastSweptAt: null,
  });
}

async function newChat(title: string): Promise<string> {
  return (await getRepositories().chats.create({ title, participants: [] } as never)).id;
}

function filing(historyId: string, overrides: Partial<HistoryFiling>): Omit<HistoryFiling, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    historyId,
    kind: 'entry',
    origin: 'sweep',
    sceneCloseId: null,
    mountPointId: 'mp-1',
    path: 'Knowledge/History/2026-11-02.md',
    runId: 'run-1',
    leads: [],
    sources: [],
    itemCount: 0,
    facts: [],
    proposedText: null,
    baseMtime: null,
    status: 'unreviewed',
    filedAt: '2026-11-02T00:00:00.000Z',
    settledAt: null,
    ...overrides,
  };
}

describe('histories', () => {
  it('keeps one history per owner: a second upsert returns the first', async () => {
    const repos = getRepositories();
    const projectId = randomUUID();
    const first = await repos.histories.upsertForOwner('project', projectId, newHistory('project', projectId, true));
    const second = await repos.histories.upsertForOwner('project', projectId, newHistory('project', projectId, false));

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.row.id).toBe(first.row.id);
    expect(second.row.sweepEnabled).toBe(true);
    expect(await repos.histories.findByOwner('project', projectId)).toMatchObject({
      id: first.row.id, ownerKind: 'project', ownerId: projectId, sourceProjectIds: [], sweepFrom: SWEEP_FROM,
    });
  });

  it("keeps one General history, whatever owner id a caller passes, and never offers it to the sweep", async () => {
    const repos = getRepositories();
    const general = await repos.histories.upsertForOwner('general', null, newHistory('general', null, true));
    const again = await repos.histories.upsertForOwner('general', randomUUID(), newHistory('general', null, true));
    expect(again.row.id).toBe(general.row.id);
    expect(general.row.ownerId).toBeNull();
    // The NULL owner reads back as null (it once read back as undefined and
    // failed the schema, so no General history could be read at all).
    expect(await repos.histories.findByOwner('general', null)).toMatchObject({ id: general.row.id, ownerId: null });
    expect((await repos.histories.findAllOrThrow()).some((h) => h.id === general.row.id)).toBe(true);

    // The unique index holds even past the repository's own check.
    await expect(repos.histories.create(newHistory('general', null, true)())).rejects.toThrow();

    const sweepable = await repos.histories.findSweepEnabled();
    expect(sweepable.map((h) => h.ownerKind)).not.toContain('general');
  });

  it('offers only enabled histories to the sweep, with their source projects round-tripped', async () => {
    const repos = getRepositories();
    const groupId = randomUUID();
    const narrowedTo = [randomUUID(), randomUUID()];
    const enabled = await repos.histories.upsertForOwner('group', groupId, () => ({
      ...newHistory('group', groupId, true)(), sourceProjectIds: narrowedTo,
    }));
    const disabledOwner = randomUUID();
    const disabled = await repos.histories.upsertForOwner('project', disabledOwner, newHistory('project', disabledOwner, false));

    const ids = (await repos.histories.findSweepEnabled()).map((h) => h.id);
    expect(ids).toContain(enabled.row.id);
    expect(ids).not.toContain(disabled.row.id);
    expect((await repos.histories.findById(enabled.row.id))?.sourceProjectIds).toEqual(narrowedTo);

    await repos.histories.markSwept(enabled.row.id, '2026-11-03T04:00:00.000Z');
    expect((await repos.histories.findById(enabled.row.id))?.lastSweptAt).toBe('2026-11-03T04:00:00.000Z');

    expect(await repos.histories.deleteByOwner('group', groupId)).toBe(1);
    expect(await repos.histories.findByOwner('group', groupId)).toBeNull();
  });
});

describe('history_sweep_cursors', () => {
  it('moves a cursor forward and never back', async () => {
    const repos = getRepositories();
    const historyId = randomUUID();
    const chatId = await newChat('The Clocktower Ledger');

    await repos.historySweepCursors.setCursor(historyId, chatId, 'm-5', '2026-11-05T00:00:00.000Z');
    await repos.historySweepCursors.setCursor(historyId, chatId, 'm-9', '2026-11-09T00:00:00.000Z');
    await repos.historySweepCursors.setCursor(historyId, chatId, 'm-7', '2026-11-07T00:00:00.000Z');

    const cursors = await repos.historySweepCursors.findByHistoryId(historyId);
    expect(cursors.size).toBe(1);
    expect(cursors.get(chatId)).toMatchObject({ id: `${historyId}:${chatId}`, lastMessageId: 'm-9' });
    expect(await repos.historySweepCursors.findByChatId(chatId)).toHaveLength(1);

    expect(await repos.historySweepCursors.deleteByChatId(chatId)).toBe(1);
    expect((await repos.historySweepCursors.findByHistoryId(historyId)).size).toBe(0);
  });
});

describe('history_filings', () => {
  it('round-trips a filing, lists newest first, and leaves discarded entries out of recent ones', async () => {
    const repos = getRepositories();
    const historyId = randomUUID();
    const older = await repos.historyFilings.create(filing(historyId, {
      filedAt: '2026-11-02T00:00:00.000Z',
      leads: ['The bell was recast'],
      sources: [{ chatId: randomUUID(), chatTitle: 'Belfry', firstMessageId: 'a', lastMessageId: 'b', itemCount: 1 }],
      itemCount: 1,
    }));
    const newer = await repos.historyFilings.create(filing(historyId, { filedAt: '2026-11-04T00:00:00.000Z', leads: ['The tower leaned'] }));
    const proposal = await repos.historyFilings.create(filing(historyId, {
      kind: 'standing-proposal', status: 'pending', filedAt: '2026-11-03T00:00:00.000Z',
      facts: ['The tower leans.'], proposedText: '# Standing facts', baseMtime: 1730000000000.5, path: null,
    }));

    expect((await repos.historyFilings.findByHistoryId(historyId)).map((f) => f.id)).toEqual([newer.id, proposal.id, older.id]);
    expect((await repos.historyFilings.findById(older.id))).toMatchObject({
      leads: ['The bell was recast'], itemCount: 1,
      sources: [{ chatTitle: 'Belfry', firstMessageId: 'a', lastMessageId: 'b', itemCount: 1 }],
    });
    expect(await repos.historyFilings.findPendingProposal(historyId)).toMatchObject({
      id: proposal.id, facts: ['The tower leans.'], baseMtime: 1730000000000.5,
    });
    expect((await repos.historyFilings.findWantingAttention(historyId)).map((f) => f.id).sort())
      .toEqual([newer.id, proposal.id, older.id].sort());

    await repos.historyFilings.markSettled(newer.id, 'discarded', '2026-11-05T00:00:00.000Z');
    expect((await repos.historyFilings.findRecentEntries([historyId], 10)).map((f) => f.id)).toEqual([older.id]);
    expect((await repos.historyFilings.findById(newer.id))?.settledAt).toBe('2026-11-05T00:00:00.000Z');
    expect(await repos.historyFilings.findRecentEntries([], 10)).toEqual([]);

    expect(await repos.historyFilings.deleteByHistoryId(historyId)).toBe(3);
  });
});

describe('chat_scene_closes', () => {
  it('returns a chat\'s closes in seq order with the record round-tripped, and holds one close per seq', async () => {
    const repos = getRepositories();
    const chatId = await newChat('The Ballroom Ledger');
    const base = { chatId, title: '', record: [], throughAt: '2026-11-02T00:00:00.000Z' };
    const second = await repos.chatSceneCloses.create({ ...base, seq: 2, kind: 'dismissed', throughMessageId: 'm-20' });
    const first = await repos.chatSceneCloses.create({
      ...base, seq: 1, kind: 'filed', throughMessageId: 'm-10', title: 'The first waltz',
      record: [{
        lead: 'A glove was lost', text: 'Someone lost a glove on the stair.', timePhrase: 'before midnight',
        firstMessageId: 'm-3', lastMessageId: 'm-9', witnessCharacterIds: ['c-1'],
        scopes: [{ kind: 'general' }], worldChange: null,
      }],
    });

    const closes = await repos.chatSceneCloses.findByChatId(chatId);
    expect(closes.map((c) => c.id)).toEqual([first.id, second.id]);
    expect(closes[0].record[0]).toMatchObject({ lead: 'A glove was lost', scopes: [{ kind: 'general' }], witnessCharacterIds: ['c-1'] });
    expect((await repos.chatSceneCloses.findLatestByChatId(chatId))?.id).toBe(second.id);

    await expect(repos.chatSceneCloses.create({ ...base, seq: 2, kind: 'filed', throughMessageId: 'm-30' })).rejects.toThrow();

    expect(await repos.chatSceneCloses.deleteByChatId(chatId)).toBe(2);
    expect(await repos.chatSceneCloses.findLatestByChatId(chatId)).toBeNull();
  });
});
