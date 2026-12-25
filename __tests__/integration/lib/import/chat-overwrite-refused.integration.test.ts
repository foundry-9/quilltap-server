/**
 * #968: an overwriting import removes the existing chat and creates the
 * bundle's copy under the same id. A bundle chat its schema refuses must be
 * refused before that removal, or neither copy is left. So must one none of
 * whose messages can be created (#1019), and a write that fails after the
 * removal must put the existing chat back (#1020).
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

const disposeChatSessions = jest.fn();
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeChatSessions: (...args: unknown[]) => disposeChatSessions(...args) },
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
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
afterEach(() => { jest.restoreAllMocks(); disposeChatSessions.mockClear(); });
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

describe('a file whose messages are damaged (#1019)', () => {
  const damage = (row: any) => { row.role = 'NARRATOR_OF_NOTHING'; };

  it('keeps the existing transcript when no message in the file can be created', async () => {
    const { chat, file } = await chatWithBundle('The Velvet Barometer');
    file.data.chats[0].messages.forEach(damage);
    file.data.chats[0].messages.push(null, { id: crypto.randomUUID(), type: 'mystery' });

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.imported.chats).toBe(0);
    expect(result.imported.messages).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('The Velvet Barometer')]);
    expect(result.warnings[0]).toContain('none of its 3 message(s)');
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.', 'Said since the export.']);
    expect(disposeChatSessions).not.toHaveBeenCalled();
  });

  it('does not count a system event as a message that survived', async () => {
    const { chat, file } = await chatWithBundle('The Gaslit Abacus');
    file.data.chats[0].messages.forEach(damage);
    file.data.chats[0].messages.push({
      id: crypto.randomUUID(), type: 'system', systemEventType: 'TITLE_GENERATION', description: 'Titled', createdAt: new Date().toISOString(),
    });

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.imported.chats).toBe(0);
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.', 'Said since the export.']);
  });

  it('keeps the existing transcript when the file\'s messages are not a list', async () => {
    const { chat, file } = await chatWithBundle('The Paper Zeppelin');
    file.data.chats[0].messages = { 0: 'torn' };

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.imported.chats).toBe(0);
    expect(result.warnings).toEqual([expect.stringContaining('The Paper Zeppelin')]);
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.', 'Said since the export.']);
  });

  it('overwrites with one warning when only some messages are damaged', async () => {
    const { chat, file } = await chatWithBundle('The Marzipan Engine');
    const [good] = file.data.chats[0].messages;
    const bad = { ...good, id: crypto.randomUUID() };
    damage(bad);
    file.data.chats[0].messages.push(bad);

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.imported.chats).toBe(1);
    expect(result.imported.messages).toBe(1);
    expect(result.warnings).toEqual([expect.stringContaining('The Marzipan Engine')]);
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
    expect(disposeChatSessions).toHaveBeenCalledWith(chat.id);
  });

  it('overwrites from a file whose chat has no messages at all', async () => {
    const { chat, file } = await chatWithBundle('The Silent Gramophone');
    file.data.chats[0].messages = [];

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.warnings).toEqual([]);
    expect(result.imported.chats).toBe(1);
    expect(await linesOf(chat.id)).toEqual([]);
  });

  it('still creates the chat from the same file when it is a duplicate', async () => {
    const { file } = await chatWithBundle('The Copper Swan');
    file.data.chats[0].messages.forEach(damage);

    const result = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy: 'duplicate' });

    expect(result.imported.chats).toBe(1);
    expect(result.warnings).toEqual([expect.stringContaining('Failed to import message')]);
  });
});

describe('a write that fails after the removal (#1020)', () => {
  /** Everything the overwrite would touch, as stored. */
  const stored = (chatId: string) => {
    const db = getRawDatabase()!;
    return {
      chat: db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId),
      messages: db.prepare('SELECT * FROM chat_messages WHERE chatId = ? ORDER BY id').all(chatId),
      annotations: db.prepare('SELECT * FROM conversation_annotations WHERE chatId = ?').all(chatId),
      documents: db.prepare('SELECT * FROM chat_documents WHERE chatId = ?').all(chatId),
    };
  };

  async function annotatedChat(title: string) {
    const made = await chatWithBundle(title);
    const now = new Date().toISOString();
    await repos().conversationAnnotations.create({
      chatId: made.chat.id, messageIndex: 0, characterName: 'Philomena', content: 'A fine beginning.', createdAt: now, updatedAt: now,
    } as any);
    await repos().chatDocuments.create({ chatId: made.chat.id, filePath: 'notes.md', scope: 'project' } as any);
    const before = stored(made.chat.id);
    expect(before.messages).toHaveLength(2);
    expect(before.annotations).toHaveLength(1);
    expect(before.documents).toHaveLength(1);
    return { ...made, before };
  }

  async function expectKept(chatId: string, title: string, file: any, before: ReturnType<typeof stored>) {
    const result = await executeImport(SINGLE_USER_ID, file, options);
    expect(result.imported.chats).toBe(0);
    expect(result.imported.messages).toBe(0);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain(`Failed to import chat "${title}"`);
    expect(stored(chatId)).toEqual(before);
    expect(getRawDatabase()!.inTransaction).toBe(false);
    expect(disposeChatSessions).not.toHaveBeenCalled();
  }

  it('puts the chat back when the create fails', async () => {
    const { chat, file, before } = await annotatedChat('The Ivory Semaphore');
    jest.spyOn(repos().chats, 'create').mockRejectedValue(new Error('database or disk is full'));
    await expectKept(chat.id, 'The Ivory Semaphore', file, before);
  });

  it('puts the chat back when a message cannot be written partway', async () => {
    const { chat, file, before } = await annotatedChat('The Quicksilver Post');
    const [first] = file.data.chats[0].messages;
    // The damaged row's own warning goes with the transcript it was about.
    file.data.chats[0].messages.push({ ...first, id: crypto.randomUUID(), role: 'NOBODY' }, { ...first, id: crypto.randomUUID() });
    const chats = repos().chats;
    const addMessage = chats.addMessage.bind(chats);
    let calls = 0;
    jest.spyOn(chats, 'addMessage').mockImplementation(async (chatId, message) => {
      if (++calls === 3) throw new Error('disk I/O error');
      return addMessage(chatId, message);
    });
    await expectKept(chat.id, 'The Quicksilver Post', file, before);
    expect(calls).toBe(3);
  });

  it('puts the chat back when its old messages cannot be deleted', async () => {
    const { chat, file, before } = await annotatedChat('The Walnut Telegraph');
    jest.spyOn(repos().conversationAnnotations, 'deleteAllForChat').mockRejectedValue(new Error('disk I/O error'));
    await expectKept(chat.id, 'The Walnut Telegraph', file, before);
  });

  it('puts the chat back when every message id belongs to another chat', async () => {
    const { chat, file, before } = await annotatedChat('The Lamplit Ledger');
    const other = await repos().chats.create({ title: 'Elsewhere' } as any);
    const id = crypto.randomUUID();
    await repos().chats.addMessage(other.id, { ...file.data.chats[0].messages[0], id });
    file.data.chats[0].messages[0].id = id;
    await expectKept(chat.id, 'The Lamplit Ledger', file, before);
  });

  it('reports the first error when SQLite has already rolled back by itself', async () => {
    const { chat, file, before } = await annotatedChat('The Mother-of-Pearl Dial');
    jest.spyOn(repos().chats, 'create').mockImplementation(async () => {
      getRawDatabase()!.exec('ROLLBACK');
      throw new Error('database or disk is full');
    });
    const result = await executeImport(SINGLE_USER_ID, file, options);
    expect(result.warnings).toEqual(['Failed to import chat "The Mother-of-Pearl Dial": database or disk is full']);
    expect(stored(chat.id)).toEqual(before);
  });

  it('never lets another task run inside the transaction', async () => {
    const { file } = await annotatedChat('The Unhurried Metronome');
    // Runs whenever the import waits on anything but the database.
    let sampling = true;
    let seenOpen = 0;
    const sample = () => {
      if (!sampling) return;
      if (getRawDatabase()!.inTransaction) seenOpen++;
      setImmediate(sample);
    };
    setImmediate(sample);
    const result = await executeImport(SINGLE_USER_ID, file, options).finally(() => { sampling = false; });
    expect(result.imported.chats).toBe(1);
    expect(seenOpen).toBe(0);
  });
});
