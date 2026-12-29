/**
 * A chats export carries as many memories as the chats picker and the preview
 * announce, whatever became of the characters that hold them. A real instance.
 */

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { previewExport } from '@/lib/export/quilltap-export-service';
import { handleExportEntities } from '@/lib/system-tools/export';
import type { ExportOptions, QtapRecord } from '@/lib/export/types';

/** A store id the mount index has never held. */
const MISSING_STORE_ID = '7a1d0c55-0000-4000-8000-00000000beef';

let instance: RealInstance;
const now = '2026-05-10T20:00:00.000Z';

const seatOf = (characterId: string, displayOrder: number) => ({
  id: crypto.randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', isActive: true, displayOrder, createdAt: now, updatedAt: now,
});
const remember = (characterId: string, chatId: string, summary: string) => getRepositories().memories.create({
  characterId, chatId, content: `${summary}.`, summary, keywords: [], tags: [], importance: 0.5, source: 'MANUAL',
} as never);
const newCharacter = async (name: string) =>
  (await getRepositories().characters.create({ userId: SINGLE_USER_ID, name, description: 'Keeps the lamps.' } as never)).id;

async function exported(chatId: string) {
  const options = { type: 'chats', scope: 'selected', selectedIds: [chatId], includeMemories: true } as ExportOptions;
  const records: QtapRecord[] = [];
  for await (const record of streamExportRecords(options)) records.push(record);
  const { memoryCount } = await previewExport(options);
  const answer = await handleExportEntities(
    new Request('http://localhost/api/v1/system/tools?action=export-entities&type=chats'),
    { user: { id: SINGLE_USER_ID } } as never,
  );
  const body = await answer.json();
  const entities = (body.entities ?? body.data?.entities) as Array<{ id: string; memoryCount: number }>;
  return {
    records,
    memories: records.flatMap((record) => (record.kind === 'memory' ? [record.data.summary] : [])).sort(),
    preview: memoryCount,
    picker: entities.find((entity) => entity.id === chatId)?.memoryCount,
  };
}

beforeAll(async () => { instance = await startRealInstance('export-chat-memories', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('carries the memory of a character that is gone', async () => {
  const wren = await newCharacter('Wren Hollis');
  const chat = await getRepositories().chats.create({ title: 'The Unlit Lamp', participants: [seatOf(wren, 0)] } as never);
  await remember(wren, chat.id, 'The wick was trimmed');
  await remember(crypto.randomUUID(), chat.id, 'The oil ran out');
  await remember(wren, crypto.randomUUID(), 'Another evening');

  const { memories, preview, picker } = await exported(chat.id);

  expect(memories).toEqual(['The oil ran out', 'The wick was trimmed']);
  expect([preview, picker]).toEqual([2, 2]);
}, 240_000);

it.each([
  ['who is not seated in the chat', false],
  ['who is seated in the chat, and gives that character its name', true],
])('carries the memory of a character whose vault cannot be read, %s', async (_which, seated) => {
  const wren = await newCharacter(`Wren ${seated}`);
  const odile = await newCharacter(`Odile ${seated}`);
  const chat = await getRepositories().chats.create({
    title: 'The Broken Lens', participants: [seatOf(wren, 0), ...(seated ? [seatOf(odile, 1)] : [])],
  } as never);
  await remember(wren, chat.id, 'The lens was cracked');
  await remember(odile, chat.id, 'Who dropped the lens');
  requireMainDb('export-chat-memories test')
    .prepare('UPDATE "characters" SET "characterDocumentMountPointId" = ? WHERE "id" = ?').run(MISSING_STORE_ID, odile);
  await expect(getRepositories().characters.findById(odile)).rejects.toThrow();

  const { records, memories, preview, picker } = await exported(chat.id);

  expect(memories).toEqual(['The lens was cracked', 'Who dropped the lens']);
  expect([preview, picker]).toEqual([2, 2]);
  const chatRecord = records.find((record) => record.kind === 'chat');
  expect((chatRecord as { data: { _participantInfo: unknown[] } }).data._participantInfo).toHaveLength(seated ? 2 : 1);
  if (seated) expect(chatRecord).toMatchObject({ data: { _participantInfo: [{ characterName: 'Wren true' }, { characterName: 'Odile true' }] } });
}, 240_000);

it('reads the memories once for each chat, however many characters there are', async () => {
  const cast: string[] = [];
  for (let n = 0; n < 5; n++) cast.push(await newCharacter(`Lamplighter ${n}`));
  const chatIds: string[] = [];
  for (let n = 0; n < 3; n++) {
    const chat = await getRepositories().chats.create({ title: `Evening ${n}`, participants: [seatOf(cast[n], 0)] } as never);
    chatIds.push(chat.id);
    for (const holder of cast) await remember(holder, chat.id, `Evening ${n}`);
  }
  const prepare = jest.spyOn(requireMainDb('export-chat-memories test'), 'prepare');
  let reads: string[];
  let carried = 0;
  try {
    for await (const record of streamExportRecords({ type: 'chats', scope: 'selected', selectedIds: chatIds, includeMemories: true })) {
      if (record.kind === 'memory') carried++;
    }
    reads = prepare.mock.calls.map(([sql]) => sql).filter((sql) => /FROM "memories"/.test(sql));
  } finally {
    prepare.mockRestore();
  }
  expect(carried).toBe(15);
  expect(reads).toHaveLength(3);
}, 240_000);
