/**
 * Re-extracting a chat's memories removes only what the rebuild can write
 * again (refactor 5.1, S14.P29). Extraction writes for the characters who have
 * a seat in the chat, so a memory held by anyone else, such as a duplicate made
 * from a character file, stays. A real instance; the jobs are queued, never run.
 */

jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null,
  },
}));
// The dry run itself calls a model; what it is told to keep is the test's.
jest.mock('@/lib/memory/extraction', () => ({
  ...jest.requireActual('@/lib/memory/extraction'),
  runExtractionDryRun: jest.fn(async () => ({ turns: 0, candidates: 0 })),
}));
jest.unmock('@/lib/auth/session');

import '../../../helpers/real-instance-mocks';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { handleMemoryRegenerateChat } from '@/lib/background-jobs/handlers/memory-regenerate-chat';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { runExtractionDryRun } from '@/lib/memory/extraction';
import { previewChatWipe } from '@/lib/memory/retire';
import { handleExtractMemoriesDryRun } from '@/server/routes/v1/chats/[id]/actions/memories';
import { DELETE as memoriesDelete } from '@/server/routes/v1/memories/route';

const SAID = '2026-05-06T07:08:09.000Z';

let instance: RealInstance | undefined;
let profileId: string;
const repos = () => getRepositories();

beforeAll(async () => {
  instance = await startRealInstance('regenerate-unseated');
  profileId = (await repos().connections.create({
    name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'm', parameters: {}, tags: [], isCheap: true,
  } as never)).id;
}, 240_000);
afterEach(() => { jest.restoreAllMocks(); });
afterAll(async () => { await instance?.stop(); });

const makeCharacter = async (name: string) => (await repos().characters.create({ name } as never)).id;
const memory = async (characterId: string, chatId: string, content: string, extra: object = {}) =>
  (await repos().memories.create({
    characterId, chatId, content, summary: content, keywords: [], tags: [], importance: 0.5, source: 'AUTO', relatedMemoryIds: [], ...extra,
  } as never)).id;
const left = async (chatId: string) =>
  (await repos().memories.findStoredRowsByChatId(chatId)).map((row) => row.id).sort();

/**
 * A chat between Wren and Osric, who has since been removed from it, with a
 * memory of each, one of an answerer who never had a seat, and the memories of
 * a duplicate of Wren made here from her own file.
 */
async function duplicated() {
  const wren = await makeCharacter('Wren Talloway');
  const osric = await makeCharacter('Osric Pennyfeather');
  const answerer = await makeCharacter('Dorcas Finch');
  const seat = (characterId: string, displayOrder: number, more: object = {}) => ({
    id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', connectionProfileId: profileId,
    displayOrder, isActive: true, status: 'active', createdAt: SAID, updatedAt: SAID, ...more,
  });
  const seats = [seat(wren, 0), seat(osric, 1, { isActive: false, status: 'removed', removedAt: SAID })];
  const { id: chatId } = await repos().chats.create({ title: 'The long watch', participants: seats } as never);
  const lines = [crypto.randomUUID(), crypto.randomUUID()];
  await repos().chats.addMessage(chatId, { id: lines[0], type: 'message', role: 'USER', content: 'Is it lit?', attachments: [], createdAt: SAID } as never);
  await repos().chats.addMessage(chatId, {
    id: lines[1], type: 'message', role: 'ASSISTANT', content: 'Since four.', participantId: seats[0].id, attachments: [], createdAt: SAID,
  } as never);

  const extracted = [
    await memory(wren, chatId, 'The lamp was lit at four.', { sourceMessageId: lines[1] }),
    await memory(wren, chatId, 'Osric is tired of the stairs.', { aboutCharacterId: osric }),
  ];
  const file = await assembleExportFromStream((async function* () {
    const selection = { type: 'characters', scope: 'selected', selectedIds: [wren], includeMemories: true } as const;
    for await (const record of streamExportRecords(selection as never)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  const result = await executeImport(SINGLE_USER_ID, file, {
    conflictStrategy: 'duplicate', includeMemories: true, includeRelatedEntities: false, dates: 'kept',
  } as never);
  const copy = result.importedCharacterIds.find((id) => id !== wren)!;
  const copied = (await repos().memories.findStoredRowsByChatId(chatId)).filter((row) => row.characterId === copy).map((row) => row.id);
  expect(copied).toHaveLength(2);

  extracted.push(await memory(osric, chatId, 'The stairs are long.'));
  const unseated = [...copied, await memory(answerer, chatId, 'Wren asked about the tide.')];
  return { chatId, extracted: extracted.sort(), unseated: unseated.sort() };
}
const regenerate = (chatId: string) =>
  handleMemoryRegenerateChat({ id: crypto.randomUUID(), payload: { chatId, connectionProfileId: profileId } } as never);

/** What the wipe the dry run previews would take, by the ids the action hands it. */
async function dryRunWipe(chatId: string) {
  const chat = (await repos().chats.findById(chatId))!;
  jest.mocked(runExtractionDryRun).mockClear();
  const response = await handleExtractMemoriesDryRun(
    new Request(`http://localhost/api/v1/chats/${chatId}?action=extract-memories-dry-run`, { method: 'POST' }),
    chatId, chat, { user: { id: SINGLE_USER_ID }, repos: repos() } as never,
  );
  expect(response.status).toBe(200);
  await (response as unknown as Response).text();
  const [, options] = jest.mocked(runExtractionDryRun).mock.calls[0];
  return [...(await previewChatWipe(chatId, { keepIds: options!.wipeKeepIds }))].sort();
}

it('L373: a re-extraction keeps the memories of a holder with no seat, and takes those of every seat', async () => {
  const { chatId, unseated } = await duplicated();
  await regenerate(chatId);
  expect(await left(chatId)).toEqual(unseated);
});

it('L373: the dry run decides past the same rows', async () => {
  const { chatId, extracted } = await duplicated();
  expect(await dryRunWipe(chatId)).toEqual(extracted);
});

it('L373: neither goes on when the memories cannot be read', async () => {
  const { chatId, extracted, unseated } = await duplicated();
  const all = [...extracted, ...unseated].sort();
  const db = getRawDatabase()!;
  const prepare = db.prepare.bind(db);
  jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (/^\s*SELECT\b[\s\S]*\bFROM\s+"?memories\b/i.test(sql)) throw sqliteError('SQLITE_IOERR');
    return prepare(sql);
  }) as never);
  await expect(dryRunWipe(chatId)).rejects.toThrow('disk I/O error');
  expect(runExtractionDryRun).not.toHaveBeenCalled();
  await expect(regenerate(chatId)).rejects.toThrow('disk I/O error');
  jest.restoreAllMocks();
  expect(await left(chatId)).toEqual(all);
});

it('Delete Memories takes them all, whoever holds them', async () => {
  const { chatId, extracted, unseated } = await duplicated();
  const response = await (memoriesDelete as any)(new Request(`http://localhost/api/v1/memories?chatId=${chatId}`, { method: 'DELETE' }));
  expect(await response.json()).toMatchObject({ success: true, deletedCount: extracted.length + unseated.length });
  expect(await left(chatId)).toEqual([]);
});
