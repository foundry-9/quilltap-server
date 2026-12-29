/**
 * A failed read of a vault or store document is never "nothing there"
 * (refactor 5.1, S1.P16). Each case makes one statement fail with the driver's
 * disk error, between reads that succeed, on a throwaway instance: the save or
 * the delete that rested on the read must refuse, and the files must be as
 * they were.
 */

jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import { whileReadsFail, type Matches } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import {
  DEPICTION_GUIDELINES_FILENAME,
  LANTERN_AESTHETICS_FILENAME,
  getProjectOfficialMountPointId,
  resolveAesthetic,
  resolveDepictionGuidelines,
} from '@/lib/image-gen/aesthetic';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { readDatabaseDocumentIfExists, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { onDocumentWritten } from '@/lib/mount-index/db-store-events';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { captionTargetAt, writeCaption } from '@/lib/mount-index/link-caption';
import { createInMount, renameFolderInMount } from '@/lib/wardrobe/vault-writes';
import { projectVaultWardrobe } from '@/lib/wardrobe/vault-sync';
import { readWardrobeInstructionsFile, writeWardrobeInstructionsFile } from '@/lib/wardrobe/wardrobe-instructions';
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location';
import { createInventoryItem, deleteInventoryItem, instantiate, updateInventoryItem } from '@/lib/inventory/item-mutations';
import type { InventoryRecord } from '@/lib/schemas/inventory.types';
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types';

let instance: RealInstance;
const repos = () => getRepositories();

// ─── One failing statement ───────────────────────────────────────────────────

const mountIndex = () => getRawMountIndexDatabase()!;

/** The read of one document by its path. */
const documentAt = (mountPointId: string, path: string): Matches => (sql, args) =>
  /JOIN doc_mount_documents/.test(sql) && args.includes(mountPointId) && args.includes(path);

/** A listing of the documents in a folder; `containing` for the one that looks for a text in them. */
const documentsIn = (folder: string, { containing = false } = {}): Matches => (sql, args) =>
  /JOIN doc_mount_documents/.test(sql) && /instr\(/.test(sql) === containing
  && args.some((arg) => typeof arg === 'string' && arg.startsWith(`${folder}/`));

// ─── Fixtures ────────────────────────────────────────────────────────────────

async function character(name: string): Promise<{ id: string; vault: string }> {
  const { id } = await repos().characters.create({ name } as never);
  return { id, vault: (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId! };
}

const pathsIn = async (mountPointId: string, folder: string) =>
  (await repos().docMountFileLinks.findByMountPointId(mountPointId))
    .map((link) => link.relativePath).filter((path) => path.startsWith(folder)).sort();

const garment = (title: string): WardrobeItem => ({
  id: crypto.randomUUID(), characterId: null, title, description: null, types: ['top'], componentItemIds: [],
  isDefault: false, replace: false, folder: '', archivedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}) as unknown as WardrobeItem;

beforeAll(async () => {
  instance = await startRealInstance('vault-reads', { template: true });
}, 240_000);
afterAll(async () => { await instance?.stop(); });

// ─── The wardrobe ────────────────────────────────────────────────────────────

describe('adding a garment (L005)', () => {
  it('refuses when the shelf cannot be read, and every garment is still there', async () => {
    const { id, vault } = await character('Ottoline');
    const mount = { mountPointId: vault, scope: 'character' as const, characterId: id };
    await createInMount(mount, garment('Coat'));
    await createInMount(mount, garment('Hat'));

    const outcome = await whileReadsFail(mountIndex(), documentsIn('Wardrobe'), () => createInMount(mount, garment('Scarf')), 1);

    expect(outcome.hits).toBeGreaterThan(0);
    expect(await pathsIn(vault, 'Wardrobe/')).toEqual(['Wardrobe/Coat.md', 'Wardrobe/Hat.md']);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  });

  it('refuses when an older wardrobe.json cannot be read, and that file is still there', async () => {
    const { id, vault } = await character('Perpetua');
    const legacy = JSON.stringify({ items: [{ ...garment('Cape'), characterId: id }], presets: [] });
    await writeDatabaseDocument(vault, 'wardrobe.json', legacy);

    const outcome = await whileReadsFail(mountIndex(), documentAt(vault, 'wardrobe.json'),
      () => createInMount({ mountPointId: vault, scope: 'character', characterId: id }, garment('Scarf')), 1);

    expect(outcome.hits).toBeGreaterThan(0);
    expect(await readDatabaseDocumentIfExists(vault, 'wardrobe.json')).toBe(legacy);
    expect(outcome.error).toBeDefined();
  });

  it('never sweeps a garment that the scan it was given did not see', async () => {
    const { id, vault } = await character('Quentin');
    await createInMount({ mountPointId: vault, scope: 'character', characterId: id }, garment('Coat'));
    const before = await readDatabaseDocumentIfExists(vault, 'Wardrobe/Coat.md');

    await projectVaultWardrobe(vault, id, [garment('Coat')], { duplicatePaths: new Set(), pathById: new Map() });

    expect(await pathsIn(vault, 'Wardrobe/')).toEqual(['Wardrobe/Coat-1.md', 'Wardrobe/Coat.md']);
    expect(await readDatabaseDocumentIfExists(vault, 'Wardrobe/Coat.md')).toBe(before);
  });
});

it('a folder rename never sweeps a garment that arrives between its read and its write', async () => {
  const { id, vault } = await character('Barnaby');
  // Without an id of its own, so the rename stamps the shelf first.
  await writeDatabaseDocument(vault, 'Wardrobe/Formal/Waistcoat.md', '---\ntitle: Waistcoat\ntypes: [top]\n---\n');
  const late = '---\ntitle: Gloves\ntypes: [accessories]\n---\n';
  const { docMountDocuments } = repos();
  const read = docMountDocuments.findManyByMountPointsInFolder.bind(docMountDocuments);
  let shelfReads = 0;
  const spy = jest.spyOn(docMountDocuments, 'findManyByMountPointsInFolder').mockImplementation(async (...args) => {
    const answer = await read(...args);
    // The whole shelf, read for the items to write back.
    if (args[1] === 'Wardrobe' && ++shelfReads === 1) await writeDatabaseDocument(vault, 'Wardrobe/Gloves.md', late);
    return answer;
  });
  try {
    await renameFolderInMount({ mountPointId: vault, scope: 'character', characterId: id }, 'Formal', 'Evening');
  } finally {
    spy.mockRestore();
  }
  expect(shelfReads).toBeGreaterThan(0);
  expect(await pathsIn(vault, 'Wardrobe/')).toEqual(['Wardrobe/Evening/Waistcoat.md', 'Wardrobe/Gloves.md']);
  expect(await readDatabaseDocumentIfExists(vault, 'Wardrobe/Gloves.md')).toBe(late);
});

// ─── An upload that is stored, whatever fails after ──────────────────────────

describe('an upload whose record cannot be read again after it was written', () => {
  /** The joined read of one upload by its link. */
  const uploadByLink: Matches = (sql) => /JOIN doc_mount_blobs b/.test(sql) && /WHERE l\.id = \?/.test(sql);

  it('is still a stored upload, with its text, and the store hears of it', async () => {
    const { vault } = await character('Clementine');
    const heard: string[] = [];
    const stopListening = onDocumentWritten((event) => heard.push(event.relativePath));
    const outcome = await whileReadsFail(mountIndex(), uploadByLink, () => storeMountFile({
      mountPointId: vault, relativePath: 'files/tides.txt', data: Buffer.from('High water at noon.'), originalMimeType: 'text/plain',
      treatNativeTextAsDocument: false, collisionStrategy: 'overwrite', enqueueEmbedding: false,
    }));
    stopListening();

    expect(outcome.error).toBeUndefined();
    expect(outcome.result).toMatchObject({ kind: 'blob', relativePath: 'files/tides.txt' });
    expect(heard).toContain('files/tides.txt');
    expect(await repos().docMountBlobs.findByMountPointAndPath(vault, 'files/tides.txt'))
      .toMatchObject({ extractionStatus: 'converted', extractedText: 'High water at noon.' });
  });

  it('has its caption, or a refusal that is true', async () => {
    const { vault } = await character('Dorothea');
    await storeMountFile({
      mountPointId: vault, relativePath: 'files/chart.bin', data: Buffer.from([1, 2, 3]), originalMimeType: 'application/octet-stream',
      collisionStrategy: 'overwrite', enqueueEmbedding: false,
    });
    const target = (await captionTargetAt(vault, 'files/chart.bin', repos()))!;
    const captionNow = async () => (await repos().docMountBlobs.findByLinkId(target.linkId))!.description;

    for (let nth = 1; ; nth++) {
      const caption = `Chart ${nth}`;
      const outcome = await whileReadsFail(mountIndex(), () => true, () => writeCaption(target, caption, repos()), nth);
      if (outcome.error) expect(await captionNow()).not.toBe(caption);
      else expect(outcome.result).toMatchObject({ linkId: target.linkId, description: caption });
      if (outcome.hits < nth) break;
    }
    expect(await captionNow()).toMatch(/^Chart /);
  });
});

it('the dressing instructions are not "none" for their editor when they cannot be read', async () => {
  const { vault } = await character('Ursula');
  await writeWardrobeInstructionsFile(vault, 'Always gloves.');
  const outcome = await whileReadsFail(mountIndex(), documentAt(vault, 'Wardrobe/instructions.md'), () => readWardrobeInstructionsFile(vault));
  expect(outcome).toMatchObject({ hits: 1, error: { code: 'READ_FAILED' } });
});

// ─── The settings files ──────────────────────────────────────────────────────

/** Fail each read of `properties.json` in turn during `save`; what the file held afterwards, and how the save ended. */
async function failingEachRead(vault: string, original: string, save: () => Promise<unknown>) {
  const outcomes: Array<{ kept: string; refused: boolean }> = [];
  for (let nth = 1; ; nth++) {
    await writeDatabaseDocument(vault, 'properties.json', original);
    const outcome = await whileReadsFail(mountIndex(), documentAt(vault, 'properties.json'), save, nth);
    if (outcome.hits < nth) return outcomes;
    outcomes.push({ kept: (await readDatabaseDocumentIfExists(vault, 'properties.json'))!, refused: outcome.error !== undefined });
  }
}

describe('saving one setting (L006)', () => {
  it('of a character, never resets the others when a read fails', async () => {
    const { id, vault } = await character('Rosalind');
    await repos().characters.update(id, { title: 'Harbour master', aliases: ['Roz'], talkativeness: 0.9 } as never);
    const original = (await readDatabaseDocumentIfExists(vault, 'properties.json'))!;

    const outcomes = await failingEachRead(vault, original, () => repos().characters.update(id, { title: 'Pilot' } as never));

    expect(outcomes.length).toBeGreaterThan(0);
    for (const { kept } of outcomes) expect(JSON.parse(kept)).toMatchObject({ aliases: ['Roz'], talkativeness: 0.9 });
    // The read before the write refuses the save, and the file is as it was.
    expect(outcomes).toContainEqual({ kept: original, refused: true });
    // One that does not refuse has saved: only the indexing after it failed.
    for (const { kept, refused } of outcomes) if (!refused) expect(JSON.parse(kept)).toMatchObject({ title: 'Pilot' });
  });

  it('of a project, never resets the others when a read fails', async () => {
    const { id } = await repos().projects.create({ name: 'Lighthouse', color: '#112233', icon: 'lamp', allowAnyCharacter: true } as never);
    const vault = (await repos().projects.findByIdRaw(id))!.officialMountPointId!;
    const original = (await readDatabaseDocumentIfExists(vault, 'properties.json'))!;
    expect(JSON.parse(original)).toMatchObject({ color: '#112233', allowAnyCharacter: true });

    const outcomes = await failingEachRead(vault, original, () => repos().projects.update(id, { icon: 'bell' } as never));

    for (const { kept } of outcomes) expect(JSON.parse(kept)).toMatchObject({ color: '#112233', allowAnyCharacter: true });
    expect(outcomes).toContainEqual({ kept: original, refused: true });
  });
});

// ─── Inventory archetypes ────────────────────────────────────────────────────

describe('deleting an archetype (L025)', () => {
  let general: InventoryLocation;
  let holder: { id: string; vault: string };
  let shelf: InventoryLocation;
  let bow: InventoryRecord;
  const body = (fields: object) => ({
    kind: 'item', equippedByDefault: false, maxEquipped: 1, canCopy: false, isArchetype: false, parentId: null, itemIds: [], metadata: {}, ...fields,
  }) as never;
  const archetypeIsThere = async () => (await general.readItems(true)).some((record) => record.id === bow.id);
  const instanceOf = async () => (await shelf.readItems(true)).find((record) => record.parentId === bow.id);
  const remove = (force: boolean) => () => deleteInventoryItem(repos(), general, bow, { force });

  beforeEach(async () => {
    general = (await resolveInventoryLocation('general', null, repos()))!;
    holder = await character(`Sybil ${crypto.randomUUID().slice(0, 8)}`);
    shelf = (await resolveInventoryLocation('character', holder.id, repos()))!;
    bow = await createInventoryItem(repos(), general, body({ name: 'magic bow', description: 'Never misses.', isArchetype: true }));
    await instantiate(repos(), shelf, bow.id);
    expect(await instanceOf()).toBeDefined();
  });

  /** Refused, with the archetype and its instance as they were. */
  async function expectNothingDone(outcome: { hits: number; error?: Error }) {
    expect(outcome.hits).toBeGreaterThan(0);
    expect({ archetype: await archetypeIsThere(), instance: await instanceOf() }).toMatchObject({ archetype: true, instance: { parentId: bow.id } });
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
  }

  it('is refused when the objects made from it cannot be listed', async () => {
    await expectNothingDone(await whileReadsFail(mountIndex(), documentsIn('Inventory'), remove(false), 1));
  });

  it('is refused when the stores cannot be listed', async () => {
    await expectNothingDone(await whileReadsFail(mountIndex(), (sql) => /^\s*SELECT .* FROM "?doc_mount_points"?/i.test(sql), remove(false), 1));
  });

  it('is refused when a holder\'s vault cannot be looked up, forced or not', async () => {
    // `resolveInventoryMount` reads the character by its id.
    await expectNothingDone(await whileReadsFail(getRawDatabase()!, (sql, args) => /"?characters"?/.test(sql) && args.includes(holder.id), remove(true)));
  });

  it('is refused when it cannot be told whose vault holds an instance', async () => {
    // Taken for no one's, an archived character's vault would be written to.
    await expectNothingDone(await whileReadsFail(getRawDatabase()!, (sql, args) => /"?characters"?/.test(sql) && args.includes(holder.vault), remove(true)));
  });

  it('gives each instance the archetype\'s own values when the archetype cannot be found again', async () => {
    const outcome = await whileReadsFail(mountIndex(), documentsIn('Inventory', { containing: true }), remove(true));

    const [baked] = await shelf.readItems(true);
    if (outcome.error) expect(baked).toMatchObject({ parentId: bow.id });
    else expect(baked).toMatchObject({ parentId: null, name: 'magic bow', description: 'Never misses.' });
  });

  it('is refused for an edit that makes it an ordinary object while its instances cannot be listed', async () => {
    const outcome = await whileReadsFail(mountIndex(), documentsIn('Inventory'),
      () => updateInventoryItem(repos(), general, bow, { isArchetype: false }), 1);
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED' });
    expect((await general.readItems(true)).find((record) => record.id === bow.id)).toMatchObject({ isArchetype: true });
  });

  it('still goes when nothing derives from it, and bakes when forced on a sound database', async () => {
    expect(await remove(true)()).toEqual({ deleted: true, detached: 1 });
    const spare = await createInventoryItem(repos(), general, body({ name: 'spare', isArchetype: true }));
    expect(await deleteInventoryItem(repos(), general, spare)).toEqual({ deleted: true, detached: 0 });
  });
});

// ─── The guidance a picture is made with ─────────────────────────────────────

describe('the guidance a picture is made with (L022)', () => {
  let general: string;
  let project: { id: string; store: string };

  beforeAll(async () => {
    general = (await getGeneralMountPointId())!;
    const { id } = await repos().projects.create({ name: 'Harbour plays' } as never);
    project = { id, store: (await repos().projects.findByIdRaw(id))!.officialMountPointId! };
    await writeDatabaseDocument(general, LANTERN_AESTHETICS_FILENAME, 'Oil paint.');
    await writeDatabaseDocument(project.store, LANTERN_AESTHETICS_FILENAME, 'Woodcut.');
  });
  const lookOfTheProject = async () =>
    resolveAesthetic({ kind: 'lantern', projectOfficialMountPointId: await getProjectOfficialMountPointId(project.id) });

  it('is the project\'s own look, and never the general one because the project\'s could not be read', async () => {
    expect(await lookOfTheProject()).toBe('Woodcut.');
    const outcome = await whileReadsFail(mountIndex(), documentAt(project.store, LANTERN_AESTHETICS_FILENAME), lookOfTheProject);
    expect(outcome.result).toBeUndefined();
    expect(outcome.error).toMatchObject({ code: 'READ_FAILED', name: 'ImageGuidanceUnreadableError' });
  });

  it('is not the general look because the project itself could not be read', async () => {
    const outcome = await whileReadsFail(getRawDatabase()!, (sql, args) => /"?projects"?/.test(sql) && args.includes(project.id), lookOfTheProject);
    expect(outcome.result).toBeUndefined();
    expect(outcome.error).toMatchObject({ name: 'ImageGuidanceUnreadableError' });
  });

  it('is not "none" because the General store\'s id could not be read', async () => {
    const outcome = await whileReadsFail(getRawDatabase()!, (sql) => /instance_settings/.test(sql), () => resolveAesthetic({ kind: 'lantern' }));
    expect(outcome.hits).toBeGreaterThan(0);
    expect(outcome.result).toBeUndefined();
    expect(outcome.error).toMatchObject({ name: 'ImageGuidanceUnreadableError' });
  });

  it('never leaves out a character\'s depiction guidelines that could not be read', async () => {
    const { id, vault } = await character('Tamsin');
    await writeDatabaseDocument(vault, DEPICTION_GUIDELINES_FILENAME, 'Always with the scar.');
    const guidelines = () => resolveDepictionGuidelines([{
      character: { id, name: 'Tamsin', characterDocumentMountPointId: vault }, outward: { knownCharacterId: id, name: 'Tamsin' },
    }]);
    expect(await guidelines()).toHaveLength(1);
    const outcome = await whileReadsFail(mountIndex(), documentAt(vault, DEPICTION_GUIDELINES_FILENAME), guidelines);
    expect(outcome.result).toBeUndefined();
    expect(outcome.error!.message).toMatch(/Tamsin's depiction guidelines/);
  });
});
