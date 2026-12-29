/**
 * One Commonplace file per subject, whatever the subjects are called (L352).
 * The file's own front matter says whose it is; the writer, the remover and
 * the reader all go by it. On a real store.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeCommonplaceDigestsToVault, type CommonplaceMirrorFile } from '@/lib/file-storage/commonplace-digest-vault-bridge';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { loadCommonplaceCanon } from '@/lib/memory/cheap-llm-tasks/canon';
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';

const NOW = '2026-12-28T12:00:00.000Z';
const FLAG = 'commonplace_mirrors_rewritten_v2';
/** The marker of 5.0, which an upgraded instance has. */
const OLD_FLAG = 'commonplace_mirrors_rewritten_v1';
let instance: RealInstance;
const repos = () => getRepositories();

interface Person { id: string; name: string }
const character = async (name: string): Promise<Person> => {
  const { id } = await repos().characters.create({ name } as never);
  return { id, name };
};
const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
const bucket = (subject: Person, ...facts: string[]): CommonplaceMirrorFile => ({
  subjectCharacterId: subject.id, subjectName: subject.name, isSelf: false,
  digests: facts.map((content) => ({ content, kind: 'semantic' as const, occurredAt: null, reinforcedImportance: 0.7 })),
});
const mirror = (holder: Person, ...files: CommonplaceMirrorFile[]) =>
  writeCommonplaceDigestsToVault({ holderCharacterId: holder.id, files, updatedAt: NOW });
const canonOf = async (holder: Person, subject: Person) =>
  loadCommonplaceCanon({ characterId: holder.id, mountPointId: await vaultOf(holder.id) }, subject);
const filesOf = async (holder: Person) => (getRawMountIndexDatabase()!
  .prepare(`SELECT "relativePath" AS p FROM "doc_mount_file_links" WHERE "mountPointId" = ? AND "relativePath" LIKE 'Commonplace/%' ORDER BY p`)
  .all(await vaultOf(holder.id)) as Array<{ p: string }>).map((row) => row.p);

beforeAll(async () => { instance = await startRealInstance('commonplace-same-name'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

describe.each([
  ['one name', 'Barnaby', 'Barnaby'],
  ['names that differ only in letter case', 'Barnaby Tock', 'barnaby tock'],
  ['names that differ only in the case of an accented letter', 'Émile', 'émile'],
  ['names that are written alike in a file name', 'Tick: Tock', 'Tick? Tock'],
])('two subjects with %s', (_what, firstName, secondName) => {
  it('each have a file, and each is read back as its own', async () => {
    const [holder, one, two] = [await character('Ottoline'), await character(firstName), await character(secondName)];
    expect(await mirror(holder, bucket(one, 'Mends clocks.'), bucket(two, 'Sells umbrellas.'))).toMatchObject({ written: 2 });

    expect(await filesOf(holder)).toHaveLength(2);
    expect(await canonOf(holder, one)).toBe('- Mends clocks.');
    expect(await canonOf(holder, two)).toBe('- Sells umbrellas.');

    // The second round finds each file again, whichever comes first.
    expect(await mirror(holder, bucket(two, 'Sells umbrellas.'), bucket(one, 'Mends clocks.'))).toMatchObject({ written: 0, unchanged: 2 });
    expect(await filesOf(holder)).toHaveLength(2);
  }, 240_000);

  it('keep the other\'s file when one has no digest left', async () => {
    const [holder, one, two] = [await character('Ottoline'), await character(firstName), await character(secondName)];
    await mirror(holder, bucket(one, 'Mends clocks.'));
    // Nothing of the second's is there, and the first's is not the second's to remove.
    expect((await mirror(holder, bucket(two))).removed ?? 0).toBe(0);
    expect(await canonOf(holder, one)).toBe('- Mends clocks.');

    await mirror(holder, bucket(two, 'Sells umbrellas.'));
    expect((await mirror(holder, bucket(one))).removed).toBe(1);
    expect(await canonOf(holder, one)).toBeNull();
    expect(await canonOf(holder, two)).toBe('- Sells umbrellas.');
  }, 240_000);
});

it('does not give one subject the other\'s facts when it has no file of its own', async () => {
  const [holder, one, two] = [await character('Ottoline'), await character('Barnaby'), await character('Barnaby')];
  await mirror(holder, bucket(one, 'Mends clocks.'));
  expect(await canonOf(holder, two)).toBeNull();
}, 240_000);

it('keeps two apart when both are written at once', async () => {
  const [holder, one, two] = [await character('Ottoline'), await character('Barnaby'), await character('Barnaby')];
  await Promise.all([mirror(holder, bucket(one, 'Mends clocks.')), mirror(holder, bucket(two, 'Sells umbrellas.'))]);
  expect([await canonOf(holder, one), await canonOf(holder, two)]).toEqual(['- Mends clocks.', '- Sells umbrellas.']);
}, 240_000);

it('writes a lone subject\'s file at its name, over one that says nobody\'s', async () => {
  const [holder, one] = [await character('Ottoline'), await character('Barnaby')];
  const vault = await vaultOf(holder.id);
  await writeDatabaseDocument(vault, 'Commonplace/Barnaby.md', 'An out-of-date copy.');
  await mirror(holder, bucket(one, 'Mends clocks.'));
  expect(await filesOf(holder)).toEqual(['Commonplace/Barnaby.md']);
  expect(await readDatabaseDocumentIfExists(vault, 'Commonplace/Barnaby.md')).toContain('Mends clocks.');
}, 240_000);

/** A mirror as an import left it before 5.1: about a character whose id is nobody's here. */
async function leaveMirrorOfNobody(holder: Person, name: string): Promise<void> {
  const nobody = { id: crypto.randomUUID(), name };
  await mirror(holder, bucket(nobody, 'Mends clocks.'));
  expect(await readDatabaseDocumentIfExists(await vaultOf(holder.id), `Commonplace/${name}.md`)).toContain(nobody.id);
}
const digest = (holder: Person, subject: Person, content: string) => repos().memories.create({
  characterId: holder.id, aboutCharacterId: subject.id, content, summary: content, keywords: [], tags: [],
  importance: 0.6, reinforcedImportance: 0.6, source: 'CONSOLIDATED', embedding: new Float32Array([1, 0, 0]),
} as never);

describe('a file whose subject is no character here', () => {
  it('is taken over by the one-time pass after an upgrade, which leaves one file that is read', async () => {
    const [holder, one] = [await character('Ottoline'), await character('Barnaby')];
    await leaveMirrorOfNobody(holder, one.name);
    await digest(holder, one, 'Mends clocks and watches.');
    writeInstanceSettingTextSync(OLD_FLAG, 'true');
    deleteInstanceSettingSync(FLAG);

    expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: false, failed: 0 });
    expect(await filesOf(holder)).toEqual(['Commonplace/Barnaby.md']);
    expect(await canonOf(holder, one)).toBe('- Mends clocks and watches.');
    expect(readInstanceSettingTextSync(FLAG)).toBe('true');
  }, 240_000);

  it('gives its place to a character of that name who comes back with a new id', async () => {
    const [holder, before] = [await character('Ottoline'), await character('Barnaby')];
    await mirror(holder, bucket(before, 'Mends clocks.'));
    await repos().characters.delete(before.id);
    const after = await character('Barnaby');

    await mirror(holder, bucket(after, 'Sells umbrellas.'));
    expect(await filesOf(holder)).toEqual(['Commonplace/Barnaby.md']);
    expect(await canonOf(holder, after)).toBe('- Sells umbrellas.');
  }, 240_000);

  it('goes to one of two who share the name, and the other gets its own', async () => {
    const [holder, one, two] = [await character('Ottoline'), await character('Barnaby'), await character('Barnaby')];
    await leaveMirrorOfNobody(holder, one.name);
    await mirror(holder, bucket(one, 'Mends clocks.'), bucket(two, 'Sells umbrellas.'));
    expect(await filesOf(holder)).toHaveLength(2);
    expect([await canonOf(holder, one), await canonOf(holder, two)]).toEqual(['- Mends clocks.', '- Sells umbrellas.']);
  }, 240_000);
});

it('keeps the file of a subject who is archived', async () => {
  const [holder, one, two] = [await character('Ottoline'), await character('Barnaby'), await character('Barnaby')];
  await mirror(holder, bucket(one, 'Mends clocks.'));
  getRawDatabase()!.prepare('UPDATE "characters" SET "archivedAt" = ? WHERE "id" = ?').run(NOW, one.id);
  await mirror(holder, bucket(two, 'Sells umbrellas.'));
  expect([await canonOf(holder, one), await canonOf(holder, two)]).toEqual(['- Mends clocks.', '- Sells umbrellas.']);
}, 240_000);

it('writes nothing, and counts a failure, when it cannot tell whether the subject is still here', async () => {
  const [holder, one] = [await character('Ottoline'), await character('Barnaby')];
  await leaveMirrorOfNobody(holder, one.name);
  const asked = jest.spyOn(repos().characters, 'findExistingIds').mockResolvedValue(null);
  try {
    expect(await mirror(holder, bucket(one, 'Sells umbrellas.'))).toMatchObject({ written: 0, failed: 1 });
  } finally { asked.mockRestore(); }
  expect(await filesOf(holder)).toEqual(['Commonplace/Barnaby.md']);
  expect(await readDatabaseDocumentIfExists(await vaultOf(holder.id), 'Commonplace/Barnaby.md')).toContain('Mends clocks.');
}, 240_000);

it('follows its subject in a restore as new data, where every character has a new id', async () => {
  const [holder, one] = [await character('Ottoline the Copied'), await character('Barnaby the Copied')];
  await mirror(holder, bucket(one, 'Mends clocks.'));
  writeInstanceSettingTextSync(FLAG, 'true');
  const { zipPath } = await createBackup(SINGLE_USER_ID);
  try { await restore(zipPath, { mode: 'new-account' }); } finally { fs.rmSync(zipPath, { force: true }); }

  const copyOf = async (person: Person) => (await repos().characters.findAllRaw()).find((row) => row.name === person.name && row.id !== person.id)!;
  const [holderCopy, subjectCopy] = [await copyOf(holder), await copyOf(one)];
  expect(await canonOf(holderCopy, subjectCopy)).toBe('- Mends clocks.');
  expect(await filesOf(holderCopy)).toEqual(['Commonplace/Barnaby the Copied.md']);
  expect(await canonOf(holder, one)).toBe('- Mends clocks.');
}, 240_000);

it('follows its subject in a .qtap import that makes new characters', async () => {
  const [holder, one] = [await character('Ottoline the Sent'), await character('Barnaby the Sent')];
  await mirror(holder, bucket(one, 'Mends clocks.'));
  const file = await assembleExportFromStream((async function* () {
    const selection = { type: 'characters', scope: 'selected', selectedIds: [holder.id, one.id], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);
  await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);

  const copyOf = async (person: Person) => (await repos().characters.findAllRaw()).find((row) => row.name.startsWith(person.name) && row.id !== person.id)!;
  const [holderCopy, subjectCopy] = [await copyOf(holder), await copyOf(one)];
  // The copy is renamed on the way in; its file still has the name it left with.
  expect(await canonOf(holderCopy, { id: subjectCopy.id, name: one.name })).toBe('- Mends clocks.');
}, 240_000);
