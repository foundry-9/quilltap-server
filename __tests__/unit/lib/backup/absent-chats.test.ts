/** What a restore leaves out for a chat that did not come back (refactor 5.1, S7.P33, L354). */

import { ID_FIELDS } from '@/lib/backup/id-fields';
import { ROWS_OF_A_CHAT, withoutRowsOfAbsentChats } from '@/lib/backup/restore/absent-chats';

const row = (id: string, chatId: string) => ({ id, chatId });
const backup = () => ({
  chats: [{ id: 'gone' }, { id: 'here' }],
  memories: [row('m-1', 'gone')],
  ...Object.fromEntries(Object.values(ROWS_OF_A_CHAT).map((key) => [key, [row('1', 'gone'), row('2', 'here'), row('3', 'elsewhere')]])),
}) as never as Parameters<typeof withoutRowsOfAbsentChats>[0];

it('knows every kind of row that belongs to one chat', () => {
  const byTheTable = ID_FIELDS
    .filter((field) => field.path === 'chatId' && field.target === 'chat' && field.onMissing === 'drop-row')
    .map((field) => field.entity);
  expect(Object.keys(ROWS_OF_A_CHAT).sort()).toEqual([...byTheTable].sort());
});

it('leaves out the rows of a chat that is not here, and nothing else', async () => {
  const data = backup();
  const kept = await withoutRowsOfAbsentChats(data, { findExistingIds: async () => new Set(['here']) });
  for (const key of Object.values(ROWS_OF_A_CHAT)) {
    expect((kept[key] as unknown as Array<{ id: string }>).map(({ id }) => id)).toEqual(['2', '3']);
  }
  expect(kept.memories).toHaveLength(1);
  expect(data.chatDocuments).toHaveLength(3);
});

it.each([
  ['every chat is here', new Set(['gone', 'here'])],
  ['it cannot be read which chats are here', null],
])('keeps every row when %s', async (_when, here) => {
  const data = backup();
  expect(await withoutRowsOfAbsentChats(data, { findExistingIds: async () => here })).toBe(data);
});
