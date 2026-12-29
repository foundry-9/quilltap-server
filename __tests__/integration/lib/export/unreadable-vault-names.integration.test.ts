/**
 * An export that names a character only in passing (a project's roster, a
 * group's members, a setting) does not need that character's vault. A real
 * instance; the chat's seats are in `chat-memories.integration.test.ts`.
 */

import '../../../helpers/real-instance-mocks';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { setMemoryMaintenanceSettings } from '@/lib/instance-settings';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import type { ExportEntityType, QtapRecord } from '@/lib/export/types';

/** A store id the mount index has never held. */
const MISSING_STORE_ID = '7a1d0c55-0000-4000-8000-00000000beef';

let instance: RealInstance;
let odile: string;
let wren: string;

const newCharacter = async (name: string) =>
  (await getRepositories().characters.create({ userId: SINGLE_USER_ID, name, description: 'Keeps the lamps.' } as never)).id;

async function loseVault(characterId: string): Promise<void> {
  requireMainDb('export-unreadable-vault-names test')
    .prepare('UPDATE "characters" SET "characterDocumentMountPointId" = ? WHERE "id" = ?').run(MISSING_STORE_ID, characterId);
  await expect(getRepositories().characters.findById(characterId)).rejects.toThrow();
}

async function exported(type: ExportEntityType, id: string): Promise<QtapRecord[]> {
  const records: QtapRecord[] = [];
  for await (const record of streamExportRecords({ type, scope: 'selected', selectedIds: [id] })) records.push(record);
  return records;
}

beforeAll(async () => {
  instance = await startRealInstance('export-unreadable-vault-names', { template: true });
  odile = await newCharacter('Odile Farrow');
  wren = await newCharacter('Wren Hollis');
  await loseVault(odile);
}, 240_000);
afterAll(async () => { await instance?.stop(); });

it('exports a project whose roster holds such a character, with its name', async () => {
  const project = await getRepositories().projects.create({ name: 'The Tide Tables', characterRoster: [odile, wren] } as never);

  const records = await exported('projects', project.id);

  expect(records.find((record) => record.kind === 'project')).toMatchObject({
    data: { characterRoster: [odile, wren], _characterRosterNames: ['Odile Farrow', 'Wren Hollis'] },
  });
}, 240_000);

it('exports every member of a group, the ones after such a character too', async () => {
  const group = await getRepositories().groups.create({ name: 'The Night Watch' } as never);
  for (const name of ['Tamsin Reed', 'Corwin Ashe', 'Isolde Marsh']) {
    await getRepositories().groupCharacterMembers.addMember(group.id, await newCharacter(name));
  }
  const members = (await getRepositories().groupCharacterMembers.findByGroupId(group.id)).map((member) => member.characterId);
  expect(members).toHaveLength(3);
  // The first one the export comes to, so that the others are after it.
  await loseVault(members[0]);

  const records = await exported('groups', group.id);

  const record = records.find((r) => r.kind === 'group') as { data: { _memberCharacterIds?: string[]; _memberNames?: string[] } };
  expect(record.data._memberCharacterIds).toEqual(members);
  expect([...(record.data._memberNames ?? [])].sort()).toEqual(['Corwin Ashe', 'Isolde Marsh', 'Tamsin Reed']);
}, 240_000);

it('exports a setting that names such a character, with its name', async () => {
  await setMemoryMaintenanceSettings({ perCharacterCapOverrides: { [odile]: 2500 } });

  const records = await exported('instance-settings', 'memoryMaintenance');

  expect(records.find((record) => record.kind === 'instance_setting')).toMatchObject({
    data: { key: 'memoryMaintenance', refs: [{ kind: 'character', path: `perCharacterCapOverrides.${odile}`, name: 'Odile Farrow' }] },
  });
}, 240_000);
