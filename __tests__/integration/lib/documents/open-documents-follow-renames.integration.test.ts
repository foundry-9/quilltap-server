/**
 * A document that is open in a chat follows the record it belongs to when that
 * is renamed or re-filed on its own page, and is closed only when the record is
 * gone (#1152). A real instance and the real doors.
 */

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../../helpers/real-instance-mocks';
import { basename } from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { createAtlasEntry, deleteAtlasEntry, moveAtlasEntriesToFolder, updateAtlasEntry } from '@/lib/atlas/item-mutations';
import { resolveAtlasLocation, type AtlasLocation } from '@/lib/atlas/location';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { setAsideUpload } from '@/lib/mount-index/vault-projection';
import { resolveScenarioLocation } from '@/lib/scenarios/location';

let instance: RealInstance;
let atlas: AtlasLocation;
let chatId: string;

const repos = () => getRepositories();
const row = (id: string) => repos().chatDocuments.findById(id);
const openIn = async (mountPointId: string, filePath: string, address: { scope: string; mountPoint: string | null } = { scope: 'document_store', mountPoint: mountPointId }) =>
  (await repos().chatDocuments.openDocument(chatId, { filePath, ...address, displayTitle: basename(filePath) } as never)).id;
/** The document is open at the path, and a file is there. */
const expectOpenAt = async (id: string, mountPointId: string, filePath: string) => {
  expect(await row(id)).toMatchObject({ filePath, displayTitle: basename(filePath), isActive: true });
  expect(await repos().docMountDocuments.findByMountPointAndPath(mountPointId, filePath)).toBeTruthy();
};

beforeAll(async () => {
  instance = await startRealInstance('open-documents-follow-renames');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  chatId = (await repos().chats.create({
    title: 'The harbor office', participants: [], tags: [], contextSummary: null, documentMode: 'split',
  } as never)).id;
});

it.each([['another name', 'The pier'], ['the same name in other letter case', 'THE QUAY']])(
  'follows a general scenario given %s', async (_what, filename) => {
    const location = (await resolveScenarioLocation('general', null, repos(), { ensure: true }))!;
    const { path } = await location.create({ filename: 'The quay', body: 'At the quay.' } as never);
    const id = await openIn(location.mountPointId, path);
    // The same store, as Quilltap General is named.
    const asGeneral = await openIn(location.mountPointId, path, { scope: 'general', mountPoint: null });
    const renamed = await location.rename(path, filename);
    await expectOpenAt(id, location.mountPointId, `Scenarios/${filename}.md`);
    await expectOpenAt(asGeneral, location.mountPointId, `Scenarios/${filename}.md`);
    await location.delete(renamed.path);
    expect((await row(id))?.isActive).toBe(false);
  });

describe('of an Atlas', () => {
  beforeEach(async () => {
    const characterId = (await repos().characters.create({ name: `Ottilie ${chatId}` } as never)).id;
    atlas = (await resolveAtlasLocation('character', characterId, repos(), { ensure: true }))!;
  });
  const entry = (name: string, folder = '') => createAtlasEntry(atlas, { name, folder, knowledge: name } as never);

  it('follows an entry that is renamed, and one that is filed in a folder', async () => {
    await atlas.createFolder('Coast');
    const beacon = await entry('Beacon');
    const id = await openIn(atlas.mountPointId, 'Atlas/Beacon.md');
    await entry('Quay');
    const other = await openIn(atlas.mountPointId, 'Atlas/Quay.md');
    await updateAtlasEntry(atlas, beacon, { name: 'Lighthouse' } as never);
    await expectOpenAt(id, atlas.mountPointId, 'Atlas/Lighthouse.md');
    await moveAtlasEntriesToFolder(atlas, [beacon.id], 'Coast');
    await expectOpenAt(id, atlas.mountPointId, 'Atlas/Coast/Lighthouse.md');
    await expectOpenAt(other, atlas.mountPointId, 'Atlas/Quay.md');
    expect(await repos().chats.findById(chatId)).toMatchObject({ documentMode: 'split' });
  });

  it('keeps two documents apart when one entry takes the name another gives up', async () => {
    const [first, second] = [await entry('Beacon'), await entry('Quay')];
    const [one, two] = [await openIn(atlas.mountPointId, 'Atlas/Beacon.md'), await openIn(atlas.mountPointId, 'Atlas/Quay.md')];
    await atlas.updateMany([{ id: first.id, patch: { name: 'Quay' } }, { id: second.id, patch: { name: 'Pier' } }]);
    await expectOpenAt(one, atlas.mountPointId, 'Atlas/Quay.md');
    await expectOpenAt(two, atlas.mountPointId, 'Atlas/Pier.md');
  });

  it('follows a folder that is renamed, and one whose entries go up when it is deleted', async () => {
    await atlas.createFolder('Coast/North');
    await entry('Beacon', 'Coast/North');
    const id = await openIn(atlas.mountPointId, 'Atlas/Coast/North/Beacon.md');
    await atlas.renameFolder('Coast', 'Shore');
    await expectOpenAt(id, atlas.mountPointId, 'Atlas/Shore/North/Beacon.md');
    await atlas.deleteFolder('Shore');
    await expectOpenAt(id, atlas.mountPointId, 'Atlas/North/Beacon.md');
  });

  it('follows an upload that is renamed out of the way of a record', async () => {
    const upload = Buffer.from('cr\xe8me', 'latin1');
    await storeMountFile({ mountPointId: atlas.mountPointId, relativePath: 'notes.md', data: upload, enqueueEmbedding: false });
    const id = await openIn(atlas.mountPointId, 'notes.md');
    expect(await setAsideUpload(atlas.mountPointId, 'notes.md')).toBe('notes-1.md');
    expect(await row(id)).toMatchObject({ filePath: 'notes-1.md', isActive: true });
  });

  it('is closed when the entry is deleted', async () => {
    const beacon = await entry('Beacon');
    const id = await openIn(atlas.mountPointId, 'Atlas/Beacon.md');
    await deleteAtlasEntry(repos(), atlas, beacon);
    expect((await row(id))?.isActive).toBe(false);
  });
});
