/**
 * #968: an overwriting import removes the existing chat and creates the
 * bundle's copy under the same id. A bundle chat its schema refuses must be
 * refused before that removal, or neither copy is left.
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

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';

let instance: RealInstance;
const repos = () => getRepositories();
const options = { conflictStrategy: 'overwrite', includeMemories: false, includeRelatedEntities: false } as any;

const exportOf = async (id: string): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);

const say = async (chatId: string, content: string) => {
  await repos().chats.addMessage(chatId, {
    id: crypto.randomUUID(), type: 'message', role: 'USER', content, attachments: [], createdAt: new Date().toISOString(),
  } as any);
};
const linesOf = async (chatId: string) => (await repos().chats.getMessages(chatId)).map((m: any) => m.content);

/** A chat with one exported line, and one said since the export. */
async function chatWithBundle(title: string) {
  const chat = await repos().chats.create({ title } as any);
  await say(chat.id, 'Wind the orrery.');
  const file = await exportOf(chat.id);
  await say(chat.id, 'Said since the export.');
  return { chat, file };
}

beforeAll(async () => { instance = await startRealInstance('chat-overwrite-refused'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('keeps the existing chat and its messages when the bundle\'s copy is refused', async () => {
  const { chat, file } = await chatWithBundle('The Brass Orrery');
  file.data.chats[0].messageCount = 'a great many';

  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(result.imported.chats).toBe(0);
  const warnings = result.warnings.filter((warning) => warning.includes('The Brass Orrery'));
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain('messageCount');
  expect(await repos().chats.findById(chat.id)).toMatchObject({ title: 'The Brass Orrery' });
  expect(await linesOf(chat.id)).toEqual(['Wind the orrery.', 'Said since the export.']);
});

it('still overwrites from a bundle of the older, pre-conversion shape', async () => {
  const { chat, file } = await chatWithBundle('The Clockwork Tea');
  const bundled = file.data.chats[0];
  // The shape before the three Concierge states.
  delete bundled.conciergeModeSetBy;
  delete bundled.conciergeModeReason;
  bundled.conciergeMode = null;
  bundled.conciergeOverride = 'OFF';

  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(result.warnings).toEqual([]);
  expect(result.imported.chats).toBe(1);
  expect(await repos().chats.findById(chat.id)).toMatchObject({ conciergeMode: 'locked' });
  expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
});

it('drops a transcript row with nothing in it, and keeps the rest of the bundle\'s copy', async () => {
  const { chat, file } = await chatWithBundle('The Tin Lighthouse');
  // What a `chat_message` record that lost its body assembles to.
  file.data.chats[0].messages.unshift(undefined);

  const result = await executeImport(SINGLE_USER_ID, file, options);

  expect(result.imported.chats).toBe(1);
  expect(result.warnings).toEqual([expect.stringContaining('The Tin Lighthouse')]);
  expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
});
