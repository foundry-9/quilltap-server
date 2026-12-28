/**
 * A chat's system events (what each background task for it spent) travel in a
 * backup and in a `.qtap` file beside its messages, and are never counted as
 * messages (#989). A real instance.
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
import { previewRestore } from '@/lib/backup/restore/preview';
import { restore } from '@/lib/backup/restore/restore';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { validateQtapExport } from '@/lib/validation/qtap-schema-validator';
import type { ChatEvent, ChatMetadata } from '@/lib/schemas/types';

const TITLE = 'The Ledger of the Lamplighters';
const SPENT = {
  type: 'system', systemEventType: 'SCENE_STATE_TRACKING', description: 'Scene state updated',
  promptTokens: 900, completionTokens: 40, totalTokens: 940, provider: 'TEST', modelName: 'small', estimatedCostUSD: 0.002,
  createdAt: '2026-05-10T20:00:01.000Z',
};

let instance: RealInstance;
let original: ChatMetadata;
let eventId: string;
const chats = () => getRepositories().chats;
const titled = async (title: string) => (await chats().findAll()).filter((chat) => chat.title === title);
const systemEventsOf = async (id: string) => (await chats().getMessages(id)).filter((event) => event.type === 'system');

/** The event as written, under whatever id it now has, and the chat's own figures as they were. */
async function expectCarried(chat: ChatMetadata) {
  const events = await systemEventsOf(chat.id);
  expect(events).toEqual([{ ...SPENT, id: expect.any(String) }]);
  expect(await chats().getMessages(chat.id)).toHaveLength(2);
  expect(chat.messageCount).toBe(original.messageCount);
  expect(chat.totalPromptTokens).toBe(original.totalPromptTokens);
  return events[0].id;
}

beforeAll(async () => {
  instance = await startRealInstance('system-events');
  const now = new Date().toISOString();
  const seat = { id: crypto.randomUUID(), type: 'CHARACTER', characterId: crypto.randomUUID(), controlledBy: 'llm', status: 'active', isActive: true, displayOrder: 0, createdAt: now, updatedAt: now };
  const { id } = await chats().create({ title: TITLE, participants: [seat], totalPromptTokens: 1234 } as never);
  await chats().addMessage(id, {
    id: crypto.randomUUID(), type: 'message', role: 'ASSISTANT', content: 'The lamps are lit.', participantId: seat.id, attachments: [], createdAt: '2026-05-10T20:00:00.000Z',
  } as never);
  eventId = crypto.randomUUID();
  await chats().addMessage(id, { ...SPENT, id: eventId } as ChatEvent);
  original = (await chats().findById(id))!;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

it.each(['new-account', 'replace'] as const)('come back in a restore (%s)', async (mode) => {
  const { zipPath, manifest } = await createBackup(SINGLE_USER_ID);
  try {
    const carried = (await titled(TITLE)).length;
    expect(manifest.counts.messages).toBe(carried);
    expect((await previewRestore(zipPath)).messages).toBe(carried);
    const summary = await restore(zipPath, { mode });
    expect(summary.messages).toBe(carried);
  } finally {
    fs.rmSync(zipPath, { force: true });
  }
  const here = await titled(TITLE);
  const [mine] = here.filter((chat) => chat.id === original.id);
  expect(await expectCarried(mine)).toBe(eventId);
  for (const copy of here.filter((chat) => chat.id !== original.id)) {
    expect(await expectCarried(copy)).not.toBe(eventId);
  }
  expect(here).toHaveLength(2);
}, 240_000);

it('come across in a .qtap file, which stays valid and counts only messages', async () => {
  const file: any = await assembleExportFromStream((async function* () {
    const selection = { type: 'chats', scope: 'selected', selectedIds: [original.id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
  expect(file.manifest.counts.messages).toBe(1);
  expect(file.data.chats[0].messages.map((event: ChatEvent) => event.type)).toEqual(['message', 'system']);
  expect(validateQtapExport(file).errors.filter((error) => error.includes('/messages'))).toEqual([]);

  const result = await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as any);

  expect(result.imported.messages).toBe(1);
  const [copy] = await titled(`${TITLE} (imported)`);
  expect(await expectCarried(copy)).not.toBe(eventId);
}, 240_000);
