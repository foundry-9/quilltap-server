/**
 * A chat deleted while an import or a restore is putting its lines in (refactor
 * 5.1, S7.P33, L354). The replay door stopped at the next batch, but its
 * callers went on: they counted the chat as brought in, wrote its attached rows
 * for a chat that was gone, and pointed its memories at it. The SillyTavern
 * imports went on adding lines to it one by one, and reported a chat (S7.P12).
 * L437 (S7.P37): a chat deleted once its own lines are in, while a restore is
 * still putting in the lines of another. A real instance.
 */

// A chat that is imported or restored is queued for search: no real job child runs it.
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));

import fs from 'fs';

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { ROWS_PER_TRANSCRIPT_BATCH } from '@/lib/database/repositories/chats-transcript.ops';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { importLegacyChat, importMultiCharacterChat } from '@/lib/import/sillytavern-import-service';
import { getRepositories } from '@/lib/repositories/factory';

const LONG = ROWS_PER_TRANSCRIPT_BATCH + 100;
const TITLE = 'The Demolished Gallery';
/** Every table whose rows belong to one chat. */
const ATTACHED = [
  'chat_messages', 'chat_documents', 'chat_informs', 'chat_scene_closes', 'chat_disguise_timeline',
  'chat_wardrobe_history', 'chat_avatar_timeline', 'conversation_annotations', 'conversation_chunks',
  'history_sweep_cursors', 'memory_extraction_cursors',
];

let instance: RealInstance | undefined;
const repos = () => getRepositories();
const db = () => getRawDatabase()!;

/** The rows, table by table, that name a chat which is not here. */
const strays = () => Object.fromEntries(ATTACHED.flatMap((table) => {
  const { n } = db().prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE "chatId" NOT IN (SELECT "id" FROM "chats")`).get() as { n: number };
  return n > 0 ? [[table, n]] : [];
}));

/** A chat of `count` lines with an open document, an annotation and an extraction cursor. */
async function chatWithRows(title: string, count: number) {
  const { id } = await repos().chats.create({ title } as never);
  const ids: string[] = [];
  const start = Date.now() - 86_400_000;
  for (let n = 0; n < count; n++) {
    ids.push(crypto.randomUUID());
    await repos().chats.addMessage(id, {
      id: ids[n], type: 'message', role: n % 2 ? 'ASSISTANT' : 'USER', content: `Line ${n}`, attachments: [],
      createdAt: new Date(start + n * 1000).toISOString(),
    } as never);
  }
  await repos().chatDocuments.create({ chatId: id, filePath: 'notes/plan.md', scope: 'project', isActive: true } as never);
  await repos().conversationAnnotations.create({
    chatId: id, messageIndex: 1, sourceMessageId: ids[1], characterName: 'Hesper', content: 'He was lying.',
  } as never);
  await repos().memoryExtractionCursors.setCursor(id, 'turn' as never, ids[count - 1]);
  return { id, ids };
}

type Filled = { id: string; title: string; n: number };
/** The chat of `TITLE`, once some of its lines are in and some not. */
const theOneBeingFilled = (chats: Filled[]) => chats.find((chat) => chat.title === TITLE && chat.n < LONG);
/** The chat whose lines are all in, once another has some of its lines in and some not. */
const theOneBeforeIt = (chats: Filled[]) =>
  chats.some((chat) => chat.n < LONG) ? chats.find((chat) => chat.n === LONG) : undefined;

/** Delete the chat that `pick` names, on the first turn that it names one. */
function deleteWhileFilling(pick = theOneBeingFilled) {
  const filled = db().prepare(
    'SELECT c.id AS id, c.title AS title, COUNT(*) AS n FROM chats c JOIN chat_messages m ON m.chatId = c.id GROUP BY c.id',
  );
  let deleted: Promise<boolean> | undefined;
  let stopped = false;
  const look = () => {
    if (stopped || deleted) return;
    const chat = pick(filled.all() as Filled[]);
    if (chat) deleted = repos().chats.delete(chat.id);
    else setImmediate(look);
  };
  return {
    watch: () => setImmediate(look),
    done: async () => { stopped = true; expect(deleted).toBeDefined(); expect(await deleted).toBe(true); },
  };
}

/** The warnings, without the one an instance with no embedding profile always gives. */
const about = (warnings: string[]) => warnings.filter((warning) => !/embedding/i.test(warning));

const exportOf = async (ids: string[]): Promise<any> => assembleExportFromStream((async function* () {
  const selection = { type: 'chats', scope: 'selected', selectedIds: ids, includeMemories: false } as any;
  for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
})() as any);

beforeAll(async () => { instance = await startRealInstance('chat-deleted-while-filling', { template: true }); }, 240_000);
beforeEach(async () => { for (const chat of await repos().chats.findAll()) await repos().chats.delete(chat.id); });
afterAll(async () => { await instance?.stop(); });

describe('L354: a chat deleted while its lines go in', () => {
  it('is not imported: one warning names it, nothing is written for it, and its memory names no chat', async () => {
    const holder = (await repos().characters.create({ name: 'Hesper' } as never)).id;
    const gone = await chatWithRows(TITLE, LONG);
    const stays = await chatWithRows('The Standing Gallery', 2);
    const file = await exportOf([gone.id, stays.id]);
    const now = new Date().toISOString();
    file.data.memories = [{
      id: crypto.randomUUID(), characterId: holder, content: 'The gallery had a skylight.', summary: 'A skylight.',
      keywords: [], tags: [], importance: 0.5, source: 'AUTO', chatId: gone.id, sourceMessageId: gone.ids[1], createdAt: now, updatedAt: now,
    }];
    for (const { id } of [gone, stays]) await repos().chats.delete(id);

    const demolition = deleteWhileFilling();
    demolition.watch();
    const result = await executeImport(SINGLE_USER_ID, file, {
      conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: false,
    } as any);
    await demolition.done();

    expect(strays()).toEqual({});
    expect(about(result.warnings)).toEqual([expect.stringMatching(/The Demolished Gallery.*deleted while/)]);
    expect(result).toMatchObject({
      success: true, imported: { chats: 1, messages: 2, chatDocuments: 1, conversationAnnotations: 1, memories: 1 },
    });
    expect(db().prepare('SELECT chatId, sourceMessageId FROM memories WHERE characterId = ?').all(holder))
      .toEqual([{ chatId: null, sourceMessageId: null }]);
  }, 240_000);

  it('is not restored: one warning names it, and nothing is written for it', async () => {
    await chatWithRows(TITLE, LONG);
    const stays = await chatWithRows('The Standing Gallery', 2);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    let summary;
    try {
      const demolition = deleteWhileFilling();
      demolition.watch();
      summary = await restore(zipPath, { mode: 'replace' });
      await demolition.done();
    } finally {
      fs.rmSync(zipPath, { force: true });
    }

    expect(strays()).toEqual({});
    expect(about(summary.warnings)).toEqual([expect.stringMatching(/The Demolished Gallery.*deleted while/)]);
    expect(summary).toMatchObject({ chats: 1, messages: 2, chatDocuments: 1, conversationAnnotations: 1 });
    expect((await repos().chatDocuments.findByChatId(stays.id))).toHaveLength(1);
  }, 240_000);
});

describe('L437: a chat deleted during a restore, after its own lines are in', () => {
  it('leaves no row behind and gives no warning, though every chat came in', async () => {
    await chatWithRows(TITLE, LONG);
    await chatWithRows('The Standing Gallery', LONG);
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    let summary;
    try {
      for (const chat of await repos().chats.findAll()) await repos().chats.delete(chat.id);
      const demolition = deleteWhileFilling(theOneBeforeIt);
      demolition.watch();
      summary = await restore(zipPath, { mode: 'replace' });
      await demolition.done();
    } finally {
      fs.rmSync(zipPath, { force: true });
    }

    expect({ strays: strays(), warnings: about(summary.warnings) }).toEqual({ strays: {}, warnings: [] });
    // Both came in, so both are counted; the rows are those of the one that is still here.
    expect(summary).toMatchObject({ chats: 2, messages: 2 * LONG, chatDocuments: 1, conversationAnnotations: 1 });
    const [stays, ...others] = await repos().chats.findAll();
    expect(others).toEqual([]);
    expect(await repos().chatDocuments.findByChatId(stays.id)).toHaveLength(1);
  }, 240_000);
});

describe('S7.P12: a SillyTavern chat deleted while its lines go in', () => {
  const character = async (name: string) => (await repos().characters.create({ name } as never)).id;
  const profile = async () => (await repos().connections.create({
    name: `A Quiet Profile ${crypto.randomUUID()}`, provider: 'OPENAI', modelName: 'gpt-4o', parameters: {},
  } as never)).id;
  const chatData = {
    messages: Array.from({ length: LONG }, (_, n) =>
      ({ name: n % 2 ? 'Hesper' : 'Tobiah', is_user: n % 2 === 0, is_name: true, send_date: Date.UTC(2024, 1, 3) + n * 1000, mes: `Line ${n}` })),
  };
  const WAYS: Array<[string, () => Promise<unknown>]> = [
    ['the wizard', async () => importMultiCharacterChat(SINGLE_USER_ID, {
      chatData,
      title: TITLE,
      mappings: [
        { speakerName: 'Tobiah', isUser: true, mappingType: 'existing_character', entityId: await character('Tobiah'), controlledBy: 'user' },
        { speakerName: 'Hesper', isUser: false, mappingType: 'existing_character', entityId: await character('Hesper'), controlledBy: 'llm' },
      ],
      defaultConnectionProfileId: await profile(),
      createMemories: true,
    } as never, repos())],
    ['one character', async () => importLegacyChat({
      chatData, title: TITLE, characterId: await character('Hesper'), connectionProfileId: await profile(),
    } as never, repos())],
  ];

  it.each(WAYS)('is not imported, and nothing is queued for it: %s', async (_way, bringIn) => {
    db().prepare('DELETE FROM background_jobs').run();
    const demolition = deleteWhileFilling();
    demolition.watch();
    const outcome = await bringIn().then(() => 'imported', (error: Error) => error.message);
    await demolition.done();

    expect(outcome).toBe('The chat was not imported: it was deleted while its messages were being put in.');
    expect(strays()).toEqual({});
    expect(db().prepare("SELECT type FROM background_jobs WHERE type IN ('CONVERSATION_RENDER', 'MEMORY_EXTRACTION')").all()).toEqual([]);
  }, 240_000);
});
