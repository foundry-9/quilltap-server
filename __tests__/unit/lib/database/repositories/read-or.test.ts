/** `readOr`, the one way to prefer an answer over a failed read (refactor 5.1, S1.P9). */

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { logger } from '@/lib/logger';
import { readOr } from '@/lib/database/repositories/read-or';
import { databaseUnavailableError, invalidRowError, readError, sqliteError } from '../../../../helpers/sqlite-fault';

const WHY = 'the list goes on without names';

beforeEach(() => jest.mocked(logger.warn).mockClear());

it('hands on what was read, an empty answer included', async () => {
  expect(await readOr(['fallback'], async () => [], WHY)).toEqual([]);
  expect(await readOr('fallback', async () => null, WHY)).toBeNull();
  expect(logger.warn).not.toHaveBeenCalled();
});

it.each([
  ['a failed read', readError('tags'), 'READ_FAILED'],
  ['a damaged row', invalidRowError('tags', 't1'), 'INVALID_ROW'],
])('answers the fallback for %s, and says why once', async (_what, error, code) => {
  expect(await readOr(0, async () => { throw error; }, WHY)).toBe(0);
  expect(jest.mocked(logger.warn).mock.calls).toEqual([
    ['Going on without something that could not be read', { why: WHY, code, error: error.message }],
  ]);
});

it.each([
  ['a mistake in the code', new TypeError('x is not a function')],
  ['a refusal by the domain', new Error('This character is archived')],
  ['a constraint', sqliteError('SQLITE_CONSTRAINT_UNIQUE')],
  ['a connection asked for outside a read', databaseUnavailableError()],
])('lets %s through', async (_what, error) => {
  await expect(readOr(null, async () => { throw error; }, WHY)).rejects.toBe(error);
});
