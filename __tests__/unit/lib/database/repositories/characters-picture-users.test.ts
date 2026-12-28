/**
 * `characters.findPictureUsers`, the one lookup of the characters that use a
 * picture, against a real in-memory SQLite database. It takes a whole folder's
 * image ids and asks once (#1031), reads the columns alone, so neither a vault
 * nor a row's validity decides the answer, and never answers "nobody" for a
 * read that failed (refactor 5.1, S1.P2).
 */

import { randomUUID } from 'crypto';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { rawQuery } from '@/lib/database/manager';
import { CharacterPicturesUnreadableError } from '@/lib/database/repositories/characters.repository';
import { characterRows } from '../../../../helpers/character-rows';
import { defineFence } from '../../../../helpers/fence';

const PORTRAIT = randomUUID();
const AVATAR_A = randomUUID();
const AVATAR_B = randomUUID();

let rows: ReturnType<typeof characterRows>;

beforeEach(() => {
  jest.mocked(rawQuery).mockClear();
  rows = characterRows();
});
afterEach(() => rows.close());

it('names each use once, for many pictures, in one read', async () => {
  const ottoline = rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT, overrides: [PORTRAIT] });
  const barnaby = rows.add({ name: 'Barnaby', overrides: [AVATAR_A, AVATAR_B, AVATAR_A] });
  rows.add({ name: 'Cordelia', defaultImageId: randomUUID(), overrides: [randomUUID()] });
  rows.add({ name: 'Digby' });
  const many = Array.from({ length: 5000 }, () => randomUUID());

  expect(await rows.repository.findPictureUsers([...many, PORTRAIT, AVATAR_A, AVATAR_B, PORTRAIT])).toEqual([
    { linkId: PORTRAIT, characterId: ottoline, name: 'Ottoline', usage: 'default' },
    { linkId: PORTRAIT, characterId: ottoline, name: 'Ottoline', usage: 'override' },
    { linkId: AVATAR_A, characterId: barnaby, name: 'Barnaby', usage: 'override' },
    { linkId: AVATAR_B, characterId: barnaby, name: 'Barnaby', usage: 'override' },
  ]);
  expect(rawQuery).toHaveBeenCalledTimes(1);
});

it('answers none for no pictures, without a read', async () => {
  expect(await rows.repository.findPictureUsers([])).toEqual([]);
  expect(await rows.repository.findPictureUsers([''])).toEqual([]);
  expect(rawQuery).not.toHaveBeenCalled();
});

it('counts a character whose vault cannot be read, and one whose row does not validate', async () => {
  rows.add({ name: 'Ottoline', defaultImageId: PORTRAIT, vaultId: randomUUID() });
  const damaged = rows.add({ name: 'Barnaby', defaultImageId: PORTRAIT });
  rows.db.prepare(`UPDATE characters SET createdAt = 'yesterday' WHERE id = ?`).run(damaged);
  expect(await rows.repository.findByIdRaw(damaged)).toBeNull();
  expect((await rows.repository.findPictureUsers([PORTRAIT])).map((use) => use.name)).toEqual(['Ottoline', 'Barnaby']);
});

it.each(['', 'null', '[]', '[null, {"chatId": "x"}]'])('takes %j for no avatars', async (overrides) => {
  rows.add({ name: 'Digby', overrides });
  expect(await rows.repository.findPictureUsers([PORTRAIT])).toEqual([]);
});

it.each(['[{"chatId":', '{}', '"x"', '0'])('throws and names the character when the avatars are not a list: %j', async (overrides) => {
  const id = rows.add({ name: 'Barnaby', overrides });
  const asked = rows.repository.findPictureUsers([PORTRAIT]);
  await expect(asked).rejects.toBeInstanceOf(CharacterPicturesUnreadableError);
  await expect(asked).rejects.toMatchObject({ characterId: id, message: expect.stringContaining('Barnaby') });
});

it('throws when the characters cannot be read', async () => {
  rows.breakReads();
  await expect(rows.repository.findPictureUsers([PORTRAIT])).rejects.toThrow('no such table');
});

defineFence({
  name: 'a second lookup of the characters by picture',
  door: 'characters.findPictureUsers(linkIds) (lib/database/repositories/characters.repository.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/database/repositories/characters.repository.ts', 'lib/files/get-file-associations.ts'],
  find: /['"`]avatarOverrides\.imageId['"`]|\bdefaultImageId: \{ \$in|findBy(?:DefaultImage|AvatarOverrideImage)Ids?\b/,
  catches: [
    "repo.findByFilter({ 'avatarOverrides.imageId': { $in: ids } })",
    'repo.findByFilter({ defaultImageId: { $in: ids } })',
    'await repos.characters.findByDefaultImageId(linkId)',
    'await repos.characters.findByAvatarOverrideImageIds(linkIds)',
  ],
  passes: [
    'await repos.characters.findPictureUsers(linkIds)',
    'await repos.characters.update(id, { defaultImageId: null })',
  ],
});
