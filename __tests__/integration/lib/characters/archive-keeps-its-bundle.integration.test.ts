/**
 * An archived character keeps its bundle (refactor 5.1, S11.P7).
 *
 * The update that commits the tombstone writes the row and then reads the vault
 * again, in another database. When that read fails the update throws, and the
 * character is archived all the same. The bundle the row names is then the only
 * way back.
 */

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { archiveCharacter, rehydrateCharacter } from '@/lib/characters/archive-service';
import { listArchiveBundleIds } from '@/lib/characters/archive-bundles';

const AT = '2025-03-04T05:06:07.000Z';

let instance: RealInstance;
const main = () => getRawDatabase()!;

interface Row { archivedAt: string | null; archiveFileId: string | null }
const rowOf = (id: string) => main().prepare('SELECT archivedAt, archiveFileId FROM characters WHERE id = ?').get(id) as Row;
const isCommitted = (id: string) => rowOf(id).archivedAt !== null;
const memoriesOf = (id: string) =>
  main().prepare('SELECT content FROM memories WHERE characterId = ? ORDER BY content').pluck().all(id);
const seatOf = async (chatId: string) => (await getRepositories().chats.findById(chatId))!.participants[0].status;

/** A character with a memory and a seat in a chat. */
async function makeCharacter(name: string) {
  const repos = getRepositories();
  const { id } = await repos.characters.create({ name, description: 'Keeps the lamps.' } as never);
  await repos.memories.create({
    characterId: id, content: 'The lamp went out at two.', summary: 'The lamp went out.', keywords: [], tags: [],
    importance: 0.5, source: 'AUTO', relatedMemoryIds: [],
  } as never);
  const chat = await repos.chats.create({
    title: 'The long watch',
    participants: [{
      id: randomUUID(), type: 'CHARACTER', characterId: id, controlledBy: 'llm', displayOrder: 0,
      isActive: true, status: 'active', createdAt: AT, updatedAt: AT,
    }],
  } as never);
  return { id, chatId: chat.id };
}

beforeAll(async () => { instance = await startRealInstance('archive-keeps-bundle', { template: true }); }, 240_000);
afterEach(() => { main().exec('DROP TRIGGER IF EXISTS refuse_tombstone'); });
afterAll(async () => { await instance?.stop(); });

it('L204: the vault cannot be read just after the commit: the archive goes on and keeps its bundle', async () => {
  const { id, chatId } = await makeCharacter('Wren Talloway');
  const before = await listArchiveBundleIds();

  const { failed, result, error } = await whileReadsFail(
    getRawMountIndexDatabase()!, () => isCommitted(id), () => archiveCharacter(SINGLE_USER_ID, id), 1,
  );

  expect(failed).toBeDefined();
  const { archiveFileId } = rowOf(id);
  expect(archiveFileId).toEqual(expect.any(String));
  expect((await listArchiveBundleIds()).filter((each) => !before.includes(each))).toEqual([archiveFileId]);
  expect(error).toBeUndefined();
  expect(result).toEqual({ archived: true, archiveFileId, pruneComplete: true });
  expect(await seatOf(chatId)).toBe('absent');
  expect(memoriesOf(id)).toEqual([]);

  await rehydrateCharacter(SINGLE_USER_ID, id);
  expect(memoriesOf(id)).toEqual(['The lamp went out at two.']);
});

it('L204: nor can the characters be read: the archive fails, and the bundle stays for the next try', async () => {
  const { id } = await makeCharacter('Osric Pennyfeather');

  // The vault once, and the characters from then on.
  const { result: characters } = await whileReadsFail(
    getRawMountIndexDatabase()!,
    () => isCommitted(id),
    () => whileReadsFail(
      main(), (sql) => /FROM "characters"/.test(sql) && isCommitted(id), () => archiveCharacter(SINGLE_USER_ID, id),
    ),
    1,
  );

  const { archiveFileId } = rowOf(id);
  expect(await listArchiveBundleIds()).toContain(archiveFileId);
  expect(characters!.hits).toBeGreaterThan(0);
  // What went wrong with the commit, and not with the question about it.
  expect(characters!.failed).toContain('"archiveFileId" = ?');
  expect(characters!.error?.message).toMatch(/doc_mount/);
  expect(memoriesOf(id)).toHaveLength(1);

  expect(await archiveCharacter(SINGLE_USER_ID, id)).toEqual({ archived: true, archiveFileId, pruneComplete: true });
  await rehydrateCharacter(SINGLE_USER_ID, id);
  expect(memoriesOf(id)).toHaveLength(1);
});

it('a commit that wrote nothing leaves no bundle and a character who is awake', async () => {
  const { id, chatId } = await makeCharacter('Ines Marlowe');
  const before = await listArchiveBundleIds();
  main().exec(`CREATE TRIGGER refuse_tombstone BEFORE UPDATE OF archivedAt ON characters
    BEGIN SELECT RAISE(ABORT, 'the disk said no'); END`);

  await expect(archiveCharacter(SINGLE_USER_ID, id)).rejects.toThrow('the disk said no');

  expect(await listArchiveBundleIds()).toEqual(before);
  expect(rowOf(id)).toEqual({ archivedAt: null, archiveFileId: null });
  expect(await seatOf(chatId)).toBe('active');
  expect(memoriesOf(id)).toHaveLength(1);
});
