/**
 * #968: an overwriting import removes the existing chat and creates the
 * bundle's copy under the same id. A bundle chat its schema refuses must be
 * refused before that removal, or neither copy is left. So must one none of
 * whose messages can be created (#1019), and a write that fails after the
 * removal must put the existing chat back (#1020). The rows attached to the
 * chat go with the old copy, so they are part of the same unit, and an import
 * that stops between the two must not leave the chat without them (#1099).
 */

// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

const disposeChatSessions = jest.fn();
jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeChatSessions: (...args: unknown[]) => disposeChatSessions(...args) },
}));

// Passes through; a test makes a phase throw with `mockRejectedValueOnce`.
jest.mock('@/lib/import/quilltap-import/import-document-stores', () => {
  const actual = jest.requireActual('@/lib/import/quilltap-import/import-document-stores');
  return { ...actual, importDocumentStores: jest.fn(actual.importDocumentStores) };
});
jest.mock('@/lib/import/quilltap-import/import-files', () => {
  const actual = jest.requireActual('@/lib/import/quilltap-import/import-files');
  return { ...actual, importFiles: jest.fn(actual.importFiles) };
});

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { importDocumentStores } from '@/lib/import/quilltap-import/import-document-stores';
import { importFiles } from '@/lib/import/quilltap-import/import-files';
import { hashEquippedSlots } from '@/lib/wardrobe/outfit-hash';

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

/**
 * A constraint that is not a uniqueness one also says the row is at fault, and
 * not the write: the row is dropped with a warning and the overwrite goes on.
 * The trigger makes SQLite raise the real failure for the marked row alone.
 */
describe.each([
  ['NOT NULL', 'INSERT INTO refusals (needed) VALUES (NULL)'],
  ['CHECK', "INSERT INTO refusals (needed, positive) VALUES ('x', 0)"],
  ['foreign key', "INSERT INTO refusals (needed, chatId) VALUES ('x', 'no-such-chat')"],
])('a row a %s constraint refuses', (_kind, violation) => {
  const db = () => getRawDatabase()!;

  beforeEach(() => {
    db().exec(`
      CREATE TABLE refusals (needed TEXT NOT NULL, positive INTEGER CHECK (positive > 0), chatId TEXT REFERENCES chats(id));
      CREATE TRIGGER refuse_message BEFORE INSERT ON chat_messages WHEN NEW.id LIKE 'dead%' BEGIN ${violation}; END;
      CREATE TRIGGER refuse_annotation BEFORE INSERT ON conversation_annotations WHEN NEW.content = 'refused' BEGIN ${violation}; END;
    `);
  });
  afterEach(() => {
    db().exec('DROP TRIGGER refuse_message; DROP TRIGGER refuse_annotation; DROP TABLE refusals;');
  });

  it('is reported, and the rest of the file\'s copy goes in', async () => {
    const { chat, file } = await chatWithBundle('The Pewter Astrolabe');
    const [good] = file.data.chats[0].messages;
    file.data.chats[0].messages.unshift({ ...good, id: `dead${crypto.randomUUID().slice(4)}` });
    const AT = new Date().toISOString();
    const annotation = { chatId: chat.id, sourceMessageId: good.id, characterName: 'Philomena', createdAt: AT, updatedAt: AT };
    file.data.conversationAnnotations = [
      { ...annotation, id: crypto.randomUUID(), messageIndex: 0, content: 'refused' },
      { ...annotation, id: crypto.randomUUID(), messageIndex: 1, content: 'kept' },
    ];

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.imported).toMatchObject({ chats: 1, messages: 1, conversationAnnotations: 1 });
    expect(result.warnings).toEqual([
      expect.stringContaining('Failed to import message in chat "The Pewter Astrolabe"'),
      expect.stringContaining('Failed to import'),
    ]);
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
    expect(db().prepare('SELECT content FROM conversation_annotations WHERE chatId = ?').all(chat.id)).toEqual([{ content: 'kept' }]);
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
    const db = getRawDatabase()!;
    const prepare = db.prepare.bind(db);
    let inserts = 0;
    jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (sql.startsWith('INSERT INTO "chat_messages"') && ++inserts === 2) throw sqliteError('SQLITE_IOERR_WRITE');
      return prepare(sql);
    }) as never);
    await expectKept(chat.id, 'The Quicksilver Post', file, before);
    expect(inserts).toBe(2);
  });

  it('puts the chat back when its old messages cannot be deleted', async () => {
    const { chat, file, before } = await annotatedChat('The Walnut Telegraph');
    getRawDatabase()!.exec(`CREATE TEMP TRIGGER refuse_messages BEFORE DELETE ON main."chat_messages" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try {
      await expectKept(chat.id, 'The Walnut Telegraph', file, before);
    } finally {
      getRawDatabase()!.exec('DROP TRIGGER refuse_messages');
    }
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

describe('the rows attached to a replaced chat (#1099)', () => {
  const TABLES = [
    'conversation_annotations', 'chat_informs', 'chat_scene_closes', 'chat_documents',
    'chat_wardrobe_history', 'chat_avatar_timeline', 'chat_disguise_timeline',
  ] as const;
  const db = () => getRawDatabase()!;
  const rowsIn = (table: string, chatId: string) =>
    db().prepare(`SELECT * FROM "${table}" WHERE "chatId" = ? ORDER BY "id"`).all(chatId) as any[];
  const stored = (chatId: string) => ({
    chat: db().prepare('SELECT * FROM chats WHERE id = ?').get(chatId),
    messages: rowsIn('chat_messages', chatId),
    ...Object.fromEntries(TABLES.map((table) => [table, rowsIn(table, chatId)])),
  });
  const countsOf = (chatId: string) => TABLES.map((table) => rowsIn(table, chatId).length);
  const AT = '2026-05-04T10:00:00.000Z';

  /** One row of each kind; `mark` tells the file's rows from the instance's. */
  async function attachOneOfEach(chatId: string, seat: string, characterId: string, messageId: string, mark: string) {
    await repos().conversationAnnotations.create({ chatId, messageIndex: 0, sourceMessageId: messageId, characterName: 'Philomena', content: mark } as any);
    const inform = await repos().chatInforms.create({
      chatId, batchId: crypto.randomUUID(), participantId: seat, contentMarkdown: mark, recordMessageId: messageId,
      permanent: false, consumedAt: null, consumedByMessageId: null,
    } as any);
    const close = await repos().chatSceneCloses.create({
      chatId, seq: 1, kind: 'filed', throughMessageId: messageId, throughAt: AT, title: mark, record: [],
    } as any);
    await repos().chatDocuments.create({ chatId, filePath: `${mark}.md`, scope: 'project' } as any);
    const slots = { top: [], bottom: [], footwear: [], accessories: [] } as any;
    expect(await repos().wardrobeHistory.upsertRows([{
      id: crypto.randomUUID(), chatId, characterId, entryIndex: 0, slots, slotsHash: hashEquippedSlots(slots), source: 'operator',
      actorCharacterId: null, actorToolName: null, isCurrent: true, createdAt: AT,
    }])).toBe(1);
    expect(await repos().avatarTimeline.upsertRows([{
      id: crypto.randomUUID(), chatId, characterId, imageId: mark, effectiveAt: AT, source: 'operator', createdAt: AT,
    }])).toBe(1);
    expect(await repos().disguiseTimeline.upsertRows([{
      id: crypto.randomUUID(), chatId, participantId: seat, characterId, entryIndex: 0, effectiveAt: AT, kind: 'off',
      disguiseId: null, disguiseName: mark, snapshot: null, announcement: 'none', knownTo: 'everyone', outfitEntryBefore: null,
      sourceMountPointId: null, sourcePath: null, hostMessageId: messageId, source: 'operator', createdAt: AT,
    }])).toBe(1);
    return { inform, close };
  }

  /** A chat whose bundle carries one of each, and whose own rows have since been replaced by others. */
  async function furnishedChat(title: string) {
    const seat = crypto.randomUUID();
    const characterId = crypto.randomUUID();
    const chat = await repos().chats.create({
      title,
      participants: [{
        id: seat, type: 'CHARACTER', characterId, displayOrder: 0, isActive: true, createdAt: AT, updatedAt: AT,
      }],
    } as any);
    await say(chat.id, 'Wind the orrery.');
    const messageId = (await repos().chats.getMessages(chat.id))[0].id as string;
    const exported = await attachOneOfEach(chat.id, seat, characterId, messageId, 'from-the-file');
    const file = await exportOf(chat.id);
    for (const table of TABLES) db().prepare(`DELETE FROM "${table}" WHERE "chatId" = ?`).run(chat.id);
    await say(chat.id, 'Said since the export.');
    await attachOneOfEach(chat.id, seat, characterId, messageId, 'from-the-instance');
    expect(countsOf(chat.id)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    return { chat, file, before: stored(chat.id), seat, characterId, messageId, exported };
  }

  const store = () => ({
    id: crypto.randomUUID(), name: `Shelf ${crypto.randomUUID()}`, basePath: '', mountType: 'database',
    includePatterns: [], excludePatterns: [], enabled: true,
  });
  /** What each table's row says of where it came from. */
  const marks = (chatId: string) => [
    rowsIn('conversation_annotations', chatId).map((r) => r.content),
    rowsIn('chat_informs', chatId).map((r) => r.contentMarkdown),
    rowsIn('chat_scene_closes', chatId).map((r) => r.title),
    rowsIn('chat_documents', chatId).map((r) => r.filePath.replace('.md', '')),
    rowsIn('chat_avatar_timeline', chatId).map((r) => r.imageId),
    rowsIn('chat_disguise_timeline', chatId).map((r) => r.disguiseName),
  ];
  const allFrom = (mark: string) => Array(6).fill([mark]);

  it('ends with exactly the file\'s rows', async () => {
    const { chat, file, exported } = await furnishedChat('The Amber Planetarium');

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.warnings).toEqual([]);
    expect(result.imported).toMatchObject({
      chats: 1, messages: 1, conversationAnnotations: 1, chatInforms: 1, chatSceneCloses: 1, chatDocuments: 1,
      wardrobeHistory: 1, avatarTimeline: 1, disguiseTimeline: 1,
    });
    expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
    expect(marks(chat.id)).toEqual(allFrom('from-the-file'));
    expect(countsOf(chat.id)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(rowsIn('chat_scene_closes', chat.id)[0].id).toBe(exported.close.id);
  });

  it.each([
    ['an annotation', () => repos().conversationAnnotations, 'create'],
    ['an inform', () => repos().chatInforms, 'create'],
    ['a scene close', () => repos().chatSceneCloses, 'create'],
    ['an open document', () => repos().chatDocuments, 'create'],
    ['the outfit history', () => repos().wardrobeHistory, 'upsertRows'],
    ['the avatar timeline', () => repos().avatarTimeline, 'upsertRows'],
    ['the disguise ledger', () => repos().disguiseTimeline, 'upsertRows'],
  ])('puts the chat back with all its rows when %s cannot be written', async (what, repo, method) => {
    const title = `The Glass Tramway (${what})`;
    const { chat, file, before } = await furnishedChat(title);
    jest.spyOn(repo() as any, method).mockRejectedValue(new Error('disk I/O error'));

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain(`Failed to import chat "${title}"`);
    expect(result.warnings[0]).toContain('disk I/O error');
    expect(result.imported.chats).toBe(0);
    expect(result.imported.chatInforms ?? 0).toBe(0);
    expect(stored(chat.id)).toEqual(before);
    expect(db().inTransaction).toBe(false);
  });

  it('points a waiting Courier turn at the file\'s informs, and puts the chat back when that fails', async () => {
    const { chat, file, before, exported } = await furnishedChat('The Pneumatic Parcel');
    file.data.chats[0].messages[0].pendingExternalDelivery = { informRowIds: [exported.inform.id], mailAlertsOwed: null };
    const spy = jest.spyOn(repos().chats, 'updateMessage').mockRejectedValue(new Error('disk I/O error'));
    const failed = await executeImport(SINGLE_USER_ID, file, options);
    expect(spy).toHaveBeenCalled();
    expect(failed.warnings).toEqual([expect.stringContaining('Failed to import chat "The Pneumatic Parcel"')]);
    expect(stored(chat.id)).toEqual(before);

    spy.mockRestore();
    const result = await executeImport(SINGLE_USER_ID, file, options);
    expect(result.warnings).toEqual([]);
    const [message] = await repos().chats.getMessages(chat.id) as any[];
    expect(message.pendingExternalDelivery.informRowIds).toEqual(rowsIn('chat_informs', chat.id).map((row) => row.id));
  });

  it.each([
    ['document stores', importDocumentStores],
    ['file library', importFiles],
  ])('leaves the old chat whole when the %s phase throws, and says so', async (_phase, phase) => {
    const { chat, file, before } = await furnishedChat('The Cobalt Funicular');
    file.data.mountPoints = [store()];
    file.data.files = [{ id: crypto.randomUUID(), originalFilename: 'chart.png' }];
    jest.mocked(phase as any).mockRejectedValueOnce(new Error('the mount index is gone'));

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.success).toBe(false);
    expect(stored(chat.id)).toEqual(before);
    expect(result.warnings).toEqual([
      expect.stringMatching(/your own copies are unchanged: "The Cobalt Funicular"/),
      expect.stringContaining('Import failed'),
    ]);
  });

  it.each([
    ['a copy, by the copy\'s own title', true, '"The Porcelain Observatory (imported)"'],
    ['a chat not here before, by its title in the file', false, '"The Porcelain Observatory"'],
  ])('names a new chat that came in without some of its rows when a later phase throws: %s', async (_what, originalHere, name) => {
    const { chat, file } = await furnishedChat('The Porcelain Observatory');
    if (!originalHere) await repos().chats.delete(chat.id);
    file.data.mountPoints = [store()];
    jest.mocked(importDocumentStores).mockRejectedValueOnce(new Error('the mount index is gone'));

    const result = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy: 'duplicate' });

    expect(result.success).toBe(false);
    const [warning] = result.warnings;
    expect(warning).toContain(`The chat ${name} was imported without all`);
    expect(warning).toContain('(open documents, outfit history, avatar timeline, disguise ledger)');
    if (originalHere) expect(marks(chat.id)).toEqual(allFrom('from-the-instance'));
  });

  it('warns of a timeline row the table refuses, and keeps the rest', async () => {
    const { chat, file } = await furnishedChat('The Lacquered Weathervane');
    db().exec(`CREATE TEMP TRIGGER refuse_avatar BEFORE INSERT ON main."chat_avatar_timeline" BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    let result;
    try {
      result = await executeImport(SINGLE_USER_ID, file, options);
    } finally {
      db().exec('DROP TRIGGER refuse_avatar');
    }
    expect(result.warnings).toEqual(['Chat "The Lacquered Weathervane": 1 avatar-timeline row(s) could not be written.']);
    expect(result.imported).toMatchObject({ chats: 1, avatarTimeline: 0, disguiseTimeline: 1 });
    expect(countsOf(chat.id)).toEqual([1, 1, 1, 1, 1, 0, 1]);
  });

  it('drops a damaged row of any kind with a warning, and replaces the chat', async () => {
    const { chat, file } = await furnishedChat('The Bakelite Aviary');
    file.data.conversationAnnotations.push({ ...file.data.conversationAnnotations[0], messageIndex: 'first', characterName: 'Barnaby' });
    file.data.chatInforms.push({ ...file.data.chatInforms[0], batchId: 7 });
    file.data.chatSceneCloses.push({ ...file.data.chatSceneCloses[0], id: crypto.randomUUID(), seq: 2, record: [null] });
    file.data.chatDocuments.push({ ...file.data.chatDocuments[0], scope: 'nowhere' });
    file.data.wardrobeHistory.push({ ...file.data.wardrobeHistory[0], entryIndex: -1 });

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.success).toBe(true);
    expect(result.warnings).toHaveLength(5);
    for (const warning of result.warnings) expect(warning).toMatch(/^Chat "The Bakelite Aviary": /);
    expect(marks(chat.id)).toEqual(allFrom('from-the-file'));
    expect(countsOf(chat.id)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  describe('a scene close whose id a row of another chat has', () => {
    /** The file's close goes into its chat while another chat holds the same id. */
    async function closeIdTaken(title: string) {
      const furnished = await furnishedChat(title);
      const { exported, messageId } = furnished;
      const other = await repos().chats.create({ title: `${title}, next door` } as any);
      await repos().chatSceneCloses.create({
        chatId: other.id, seq: 1, kind: 'filed', throughMessageId: messageId, throughAt: AT, title: 'elsewhere', record: [],
      } as any, { id: exported.close.id });
      return furnished;
    }

    it('drops the file\'s close with a warning when that row is damaged, and replaces the chat', async () => {
      const { chat, file, exported } = await closeIdTaken('The Oilcloth Almanac');
      db().prepare('UPDATE chat_scene_closes SET kind = ? WHERE id = ?').run('mislaid', exported.close.id);

      const result = await executeImport(SINGLE_USER_ID, file, options);

      expect(result.warnings).toEqual([expect.stringMatching(/^Chat "The Oilcloth Almanac": Failed to import a scene close: .*damaged/)]);
      expect(result.imported).toMatchObject({ chats: 1, chatInforms: 1, chatSceneCloses: 0 });
      expect(await linesOf(chat.id)).toEqual(['Wind the orrery.']);
      expect(rowsIn('chat_scene_closes', chat.id)).toEqual([]);
    });

    it('puts the chat back when that row cannot be read', async () => {
      const { chat, file, before } = await closeIdTaken('The Tallow Almanac');
      const main = db();
      const prepare = main.prepare.bind(main);
      let reads = 0;
      jest.spyOn(main, 'prepare').mockImplementation(((sql: string) => {
        if (/^SELECT .*FROM "chat_scene_closes" WHERE "id" = /.test(sql)) {
          reads++;
          throw sqliteError('SQLITE_BUSY');
        }
        return prepare(sql);
      }) as never);

      const result = await executeImport(SINGLE_USER_ID, file, options);

      expect(reads).toBe(1);
      expect(result.warnings).toEqual([expect.stringContaining('Failed to import chat "The Tallow Almanac": a scene close could not be written')]);
      expect(result.imported.chats).toBe(0);
      expect(stored(chat.id)).toEqual(before);
    });
  });

  it('replaces the chat, with a warning, when a waiting Courier message does not validate', async () => {
    const { chat, file, exported } = await furnishedChat('The Gutta-Percha Satchel');
    file.data.chats[0].messages[0].pendingExternalDelivery = { informRowIds: [exported.inform.id], mailAlertsOwed: null };
    // The message is in when the informs are; it is damaged between the two.
    const create = repos().chatInforms.create.bind(repos().chatInforms);
    jest.spyOn(repos().chatInforms, 'create').mockImplementation(async (...args: any[]) => {
      db().prepare('UPDATE chat_messages SET role = ? WHERE chatId = ?').run('NOBODY', chat.id);
      return (create as any)(...args);
    });

    const result = await executeImport(SINGLE_USER_ID, file, options);

    expect(result.warnings).toEqual([expect.stringContaining('Failed to reconnect a waiting Courier turn')]);
    expect(result.imported.chats).toBe(1);
    expect(marks(chat.id)).toEqual(allFrom('from-the-file'));
  });

  it.each(['overwrite', 'duplicate'])('counts the records that name no chat once per kind, however many chats there are (%s)', async (conflictStrategy) => {
    const first = await furnishedChat('The Enamel Tidepool');
    const second = await furnishedChat('The Enamel Rookery');
    const { file } = first;
    file.data.chats.push(...second.file.data.chats);
    const kinds = [
      'conversationAnnotations', 'chatInforms', 'chatSceneCloses', 'chatDocuments',
      'wardrobeHistory', 'avatarTimeline', 'disguiseTimeline',
    ];
    for (const kind of kinds) file.data[kind].push(...second.file.data[kind], null, {});

    const result = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy });

    expect(result.success).toBe(true);
    expect(result.imported.chats).toBe(2);
    expect(result.warnings).toEqual([
      'annotations', 'informs', 'scene closes', 'open documents', 'outfit history', 'avatar timeline', 'disguise ledger',
    ].map((name) => `Dropped 2 damaged record(s) (${name}): nothing in the file says which chat they belong to`));
    const mark = conflictStrategy === 'overwrite' ? 'from-the-file' : 'from-the-instance';
    for (const { chat } of [first, second]) expect(marks(chat.id)).toEqual(allFrom(mark));
  });

  it('skip leaves the chat and its rows alone; duplicate copies the file\'s beside them', async () => {
    const { chat, file, before } = await furnishedChat('The Velveteen Lock');

    const skippedResult = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy: 'skip' });
    expect(skippedResult.imported.chats).toBe(0);
    expect(skippedResult.skipped.chats).toBe(1);
    expect(stored(chat.id)).toEqual(before);

    const result = await executeImport(SINGLE_USER_ID, file, { ...options, conflictStrategy: 'duplicate' });
    expect(result.warnings).toEqual([]);
    expect(stored(chat.id)).toEqual(before);
    const copy = db().prepare('SELECT id FROM chats WHERE title = ?').get('The Velveteen Lock (imported)') as { id: string };
    expect(marks(copy.id)).toEqual(allFrom('from-the-file'));
    expect(countsOf(copy.id)).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });

  it('never lets another task run inside the transaction that writes them', async () => {
    const { file } = await furnishedChat('The Patient Escapement');
    let sampling = true;
    let seenOpen = 0;
    const sample = () => {
      if (!sampling) return;
      if (db().inTransaction) seenOpen++;
      setImmediate(sample);
    };
    setImmediate(sample);
    const result = await executeImport(SINGLE_USER_ID, file, options).finally(() => { sampling = false; });
    expect(result.imported.disguiseTimeline).toBe(1);
    expect(seenOpen).toBe(0);
  });
});
