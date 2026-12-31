/**
 * An item names its current picture by a document-store link id, inside its own
 * file. Import as New Data gives every link a new id, so each item file has to
 * be pointed at the link its picture got (refactor 5.1, S14.P11). A real
 * instance: one item with a picture in each family, taken through a backup and
 * both restore modes, and through a `.qtap` file.
 */

jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createAtlasInMount, readMountAtlas } from '@/lib/atlas/vault-writes';
import { createBackup } from '@/lib/backup/backup-service';
import { restore } from '@/lib/backup/restore/restore';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { createDisguiseInMount, readMountDisguises } from '@/lib/disguises/vault-writes';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { createInventoryInMount, readMountInventory } from '@/lib/inventory/vault-writes';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { linkFile } from '@/lib/mount-index/file-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { createInMount, mountWardrobeLocation, readMountItems } from '@/lib/wardrobe/vault-writes';

const STAMP = '2026-03-04T05:06:07.000Z';
const FAMILIES = ['Wardrobe', 'Inventory', 'Atlas', 'Disguises'] as const;
type Family = (typeof FAMILIES)[number];

let instance: RealInstance;
let nextId = 0;
const newId = () => `10000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`;
const repos = () => getRepositories();
const mountOf = (mountPointId: string) => mountWardrobeLocation(mountPointId);

interface Pictured { id: string; imageFileId?: string | null }
const READ: Record<Family, (mountPointId: string) => Promise<Pictured[]>> = {
  Wardrobe: (id) => readMountItems(mountOf(id)),
  Inventory: (id) => readMountInventory(mountOf(id)),
  Atlas: (id) => readMountAtlas(mountOf(id)),
  Disguises: (id) => readMountDisguises(mountOf(id)),
};

async function putPicture(mountPointId: string, relativePath: string): Promise<string> {
  const stored = await storeMountFile({
    mountPointId, relativePath, data: Buffer.from(`the bytes of ${relativePath}, ${++nextId}`),
    originalMimeType: 'application/octet-stream', enqueueEmbedding: false,
  });
  return stored.linkId!;
}

/** The store and the bytes a picture's link names; null when there is no such link. */
function pictureAt(linkId: string | null | undefined): { mountPointId: string; bytes: string } | null {
  const row = getRawMountIndexDatabase()!.prepare(
    'SELECT l.mountPointId, b.data FROM doc_mount_file_links l JOIN doc_mount_blobs b ON b.fileId = l.fileId WHERE l.id = ?',
  ).get(linkId ?? '') as { mountPointId: string; data: Buffer } | undefined;
  return row ? { mountPointId: row.mountPointId, bytes: row.data.toString() } : null;
}

/** Each item of a store by family: the id of the picture it names. */
async function named(mountPointId: string): Promise<Record<Family, string | null | undefined>> {
  const out = {} as Record<Family, string | null | undefined>;
  for (const family of FAMILIES) {
    const items = await READ[family](mountPointId);
    expect({ family, items: items.length }).toEqual({ family, items: 1 });
    out[family] = items[0].imageFileId;
  }
  return out;
}

/** One item with a picture in each family. */
async function furnish(mountPointId: string): Promise<void> {
  const mount = mountOf(mountPointId);
  const stamps = { createdAt: STAMP, updatedAt: STAMP };
  // Written by hand, with no id: its id is made from its store and path.
  const coat = await putPicture(mountPointId, 'Wardrobe/images/coat.bin');
  await writeDatabaseDocument(mountPointId, 'Wardrobe/Coat.md', `---\ntitle: Coat\ntypes: [top]\nimageFileId: ${coat}\n---\nA coat.\n`);
  await createInventoryInMount(mount, {
    id: newId(), name: 'Lantern', imageFileId: await putPicture(mountPointId, 'Inventory/images/lantern.bin'), folder: '', ...stamps,
  } as never);
  await createAtlasInMount(mount, {
    id: newId(), name: 'The Old Mill', imageFileId: await putPicture(mountPointId, 'Atlas/images/mill.bin'), folder: '', ...stamps,
  } as never);
  await createDisguiseInMount(mount, {
    id: newId(), name: 'Mr. Bramwell Stoat', identity: 'A dealer in clocks.',
    imageFileId: await putPicture(mountPointId, 'Disguises/images/stoat.bin'), folder: '', ...stamps,
  } as never);
}

async function newStore(name: string): Promise<string> {
  const { id } = await repos().docMountPoints.create({
    name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  return id;
}

const storesNamed = async (name: string) => (await repos().docMountPoints.findAll()).filter((one) => one.name.startsWith(name));

/** The items of `copy` name pictures of `copy` whose bytes are those of the items of `original`. */
async function expectOwnPictures(copy: string, original: Record<Family, string>): Promise<void> {
  const names = await named(copy);
  expect(Object.fromEntries(FAMILIES.map((family) => [family, pictureAt(names[family])]))).toEqual(
    Object.fromEntries(FAMILIES.map((family) => [family, { mountPointId: copy, bytes: original[family] }])),
  );
}

const bytesNamed = async (mountPointId: string) => {
  const names = await named(mountPointId);
  return Object.fromEntries(FAMILIES.map((family) => [family, pictureAt(names[family])!.bytes])) as Record<Family, string>;
};

beforeAll(async () => { instance = await startRealInstance('item-pictures-beside', { template: true }); }, 240_000);
afterAll(async () => { await instance?.stop(); });

describe('a backup', () => {
  let zipPath: string;
  let store: string;
  let annex: string;
  let shut: string;
  let bytes: Record<Family, string>;
  let before: Record<Family, string | null | undefined>;
  let archivedVault: string;

  beforeAll(async () => {
    store = await newStore('The Lodge');
    await furnish(store);
    bytes = await bytesNamed(store);
    before = await named(store);

    // Two disguises with one portrait, and one with none.
    annex = await newStore('The Annex');
    const portrait = await putPicture(annex, 'Disguises/images/twins.bin');
    for (const [name, imageFileId] of [['Ada Finch', portrait], ['Ida Finch', portrait], ['Nobody Much', null]]) {
      await createDisguiseInMount(mountOf(annex), { id: newId(), name, imageFileId, folder: '', createdAt: STAMP, updatedAt: STAMP } as never);
    }

    const character = await repos().characters.create({ name: 'Orla Quince' } as never);
    archivedVault = (await repos().characters.findByIdRaw(character.id))!.characterDocumentMountPointId!;
    await furnish(archivedVault);
    await repos().characters.update(character.id, { archivedAt: STAMP } as never);

    shut = await newStore('The Cellar');
    await furnish(shut);
    await repos().docMountPoints.update(shut, { enabled: false });

    ({ zipPath } = await createBackup(SINGLE_USER_ID));
  }, 240_000);
  afterAll(() => { if (zipPath) fs.rmSync(zipPath, { force: true }); });

  describe('restored beside what is here', () => {
    beforeAll(async () => {
      const summary = await restore(zipPath, { mode: 'new-account' });
      expect(summary.warnings.filter((warning) => /picture/.test(warning))).toEqual([]);
    }, 240_000);
    const copyOf = async (name: string, original: string) => (await storesNamed(name)).find((one) => one.id !== original)!.id;

    it.each(FAMILIES)('%s: the item names its own picture', async (family) => {
      const copy = await copyOf('The Lodge', store);
      const name = (await named(copy))[family];
      expect(name).not.toBe(before[family]);
      expect(pictureAt(name)).toEqual({ mountPointId: copy, bytes: bytes[family] });
    });

    it('two disguises that share a portrait still share it, and one without has none', async () => {

      const copy = await copyOf('The Annex', annex);
      const byName = new Map((await readMountDisguises(mountOf(copy))).map((one) => [one.name, one.imageFileId]));
      expect(pictureAt(byName.get('Ada Finch'))?.mountPointId).toBe(copy);
      expect(byName.get('Ida Finch')).toBe(byName.get('Ada Finch'));
      expect(byName.get('Nobody Much')).toBeNull();
    });

    it('a store that is switched off is restored whole', async () => {
      await expectOwnPictures(await copyOf('The Cellar', shut), await bytesNamed(shut));
    });

    it('leaves the originals alone', async () => {
      expect(await named(store)).toEqual(before);
    });

    it("does not write into an archived character's vault", async () => {
      const copies = (await repos().characters.findAll()).filter((one) => one.name.startsWith('Orla Quince'));
      const copy = copies.map((one) => one.characterDocumentMountPointId!).find((id) => id !== archivedVault)!;
      expect(copies).toHaveLength(2);
      expect(await named(copy)).toEqual(await named(archivedVault));
    });
  });

  it('restored in place of what is here, every item names its picture', async () => {
    await restore(zipPath, { mode: 'replace' });
    expect(await named(store)).toEqual(before);
    await expectOwnPictures(store, bytes);
  }, 240_000);
});

it('a .qtap file: every item of the imported copy names its picture', async () => {
  const store = await newStore('The Boathouse');
  await furnish(store);
  const bytes = await bytesNamed(store);
  const file = await assembleExportFromStream((async function* () {
    const selection = { type: 'document-stores', scope: 'selected', selectedIds: [store], includeMemories: false } as never;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as never);

  await executeImport(SINGLE_USER_ID, file, { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: false } as never);

  const copy = (await storesNamed('The Boathouse')).find((one) => one.id !== store)!;
  await expectOwnPictures(copy.id, bytes);
}, 240_000);

describe('items that cannot all be repointed', () => {
  // Every restore beside what is here doubles it, so each case has an instance of its own.
  beforeEach(async () => {
    await instance.stop();
    instance = await startRealInstance('item-pictures-beside', { template: true });
  }, 240_000);

  /** Import a backup of this instance as new data: the copy of the named store, and what was said of its pictures. */
  async function beside(name: string, original: string): Promise<{ copy: string; told: string[] }> {
    const { zipPath } = await createBackup(SINGLE_USER_ID);
    try {
      const { warnings } = await restore(zipPath, { mode: 'new-account' });
      const copy = (await storesNamed(name)).find((one) => one.id !== original)!.id;
      return { copy, told: warnings.filter((warning) => warning.includes(copy) && /picture/.test(warning)) };
    } finally {
      fs.rmSync(zipPath, { force: true });
    }
  }

  it.each([
    ['Disguises', 'Stoat', (id: string, picture: string) => `---\nid: ${id}\nname: Stoat\nimageFileId: ${picture}\n---\n`],
    ['Wardrobe', 'Cape', (id: string, picture: string) => `---\nid: ${id}\ntitle: Cape\ntypes: [top]\nimageFileId: ${picture}\n---\n`],
    ['Atlas', 'Tower', (id: string, picture: string) => `---\nid: ${id}\nname: Tower\nimageFileId: ${picture}\n---\n`],
    ['Inventory', 'Sword', (id: string, picture: string) =>
      JSON.stringify({ id, name: 'Sword', imageFileId: picture, createdAt: STAMP, updatedAt: STAMP })],
  ] as const)('%s: a copy of the file, with an older picture, does not give the item its picture', async (family, item, file) => {
    const name = `The Copied ${item}`;
    const store = await newStore(name);
    const ext = family === 'Inventory' ? 'json' : 'md';
    const id = newId();
    const first = await putPicture(store, `${family}/images/first.bin`);
    const second = await putPicture(store, `${family}/images/second.bin`);
    await writeDatabaseDocument(store, `${family}/${item}.${ext}`, file(id, second));
    await writeDatabaseDocument(store, `${family}/${item} copy.${ext}`, file(id, first));

    const { copy, told } = await beside(name, store);

    const [restored, ...others] = await READ[family](copy);
    expect(others).toEqual([]);
    expect(pictureAt(restored.imageFileId)).toEqual({ mountPointId: copy, bytes: pictureAt(second)!.bytes });
    // The item is right; that a copy of its file lies beside it is nobody's fault.
    expect(told).toEqual([]);
  }, 240_000);

  it('a garment that is refused costs its own picture only, and is named', async () => {
    await ensureBuiltInStores();
    const general = (await getGeneralMountPointId())!;
    const store = await newStore('The Looped Wardrobe');
    const [suit, piece] = [newId(), newId()];
    const pictures: Record<string, string> = {};
    for (const title of ['Boots', 'Suit', 'Veil']) {
      pictures[title] = await putPicture(store, `Wardrobe/images/${title}.bin`);
      await writeDatabaseDocument(store, `Wardrobe/${title}.md`,
        `---\nid: ${title === 'Suit' ? suit : newId()}\ntitle: ${title}\ntypes: [top]\n` +
        `${title === 'Suit' ? `componentItems: [${piece}]\n` : ''}imageFileId: ${pictures[title]}\n---\n`);
    }
    // The outfit and a piece in Quilltap General contain each other.
    await writeDatabaseDocument(general, 'Wardrobe/Piece.md',
      `---\nid: ${piece}\ntitle: Piece\ntypes: [top]\ncomponentItems: [${suit}]\n---\n`);

    const { copy, told } = await beside('The Looped Wardrobe', store);

    const byTitle = new Map((await readMountItems(mountOf(copy))).map((one) => [one.title, one.imageFileId]));
    expect(pictureAt(byTitle.get('Boots'))).toEqual({ mountPointId: copy, bytes: pictureAt(pictures.Boots)!.bytes });
    expect(pictureAt(byTitle.get('Veil'))).toEqual({ mountPointId: copy, bytes: pictureAt(pictures.Veil)!.bytes });
    expect(byTitle.get('Suit')).toBe(pictures.Suit);
    expect(told).toEqual([expect.stringMatching(new RegExp(`^Failed to repoint 1 of 3 Wardrobe pictures .*${suit}`))]);
  }, 240_000);

  it('a file that is no valid item is told of by family, store and count', async () => {
    const store = await newStore('The Spoiled Shelf');
    const picture = await putPicture(store, 'Disguises/images/nameless.bin');
    await writeDatabaseDocument(store, 'Disguises/Nameless.md', `---\nid: ${newId()}\nimageFileId: ${picture}\n---\nSecret prose.\n`);

    const { copy, told } = await beside('The Spoiled Shelf', store);

    expect(await readMountDisguises(mountOf(copy))).toEqual([]);
    expect(told).toEqual([expect.stringMatching(/^1 of 1 Disguises files/)]);
    expect(told[0]).not.toMatch(/Nameless|prose/);
  }, 240_000);

  /** Garments with a picture each, filed as the wardrobe files them. */
  async function garments(store: string, titles: readonly string[], extra: (title: string) => object = () => ({})) {
    const made = new Map<string, { id: string; picture: string }>();
    for (const title of titles) {
      const id = newId();
      const picture = await putPicture(store, `Wardrobe/images/${title}.bin`);
      await createInMount(mountOf(store), {
        id, title, types: ['top'], componentItemIds: [], imageFileId: picture, folder: '', createdAt: STAMP, updatedAt: STAMP, ...extra(title),
      } as never);
      made.set(title, { id, picture });
    }
    return made;
  }
  /** The garments of the copy that name their own picture there. */
  async function right(copy: string, made: Map<string, { picture: string }>): Promise<string[]> {
    const items = new Map((await readMountItems(mountOf(copy))).map((one) => [one.title, one.imageFileId]));
    return [...made].filter(([title, { picture }]) => {
      const there = pictureAt(items.get(title));
      return there?.mountPointId === copy && there.bytes === pictureAt(picture)!.bytes;
    }).map(([title]) => title);
  }
  const LETTERED = ['Ant', 'Bee', 'Cat', 'Dog'];

  it('however many garments are refused, every other one gets its picture', async () => {
    await ensureBuiltInStores();
    const general = (await getGeneralMountPointId())!;
    const store = await newStore('The Great Wardrobe');
    const titles = Array.from({ length: 80 }, (_, i) => `G${String(i).padStart(2, '0')}`);
    const looped = titles.filter((_, i) => i < 24 || i === 50 || i === 70);
    const piece = newId();
    const made = await garments(store, titles, (title) => (looped.includes(title) ? { componentItemIds: [piece] } : {}));
    const ids = looped.map((title) => made.get(title)!.id);
    await writeDatabaseDocument(general, 'Wardrobe/Clasp.md',
      `---\nid: ${piece}\ntitle: Clasp\ntypes: [top]\ncomponentItems: [${ids.join(', ')}]\n---\n`);

    const { copy, told } = await beside('The Great Wardrobe', store);

    expect(await right(copy, made)).toEqual(titles.filter((title) => !looped.includes(title)));
    expect(told).toEqual([expect.stringMatching(/^Failed to repoint 26 of 80 Wardrobe pictures/)]);
    expect([...made].filter(([, { id }]) => told[0].split('The reason')[0].includes(id)).map(([title]) => title)).toEqual(looped);
  }, 240_000);

  it('a garment hard-linked into a store that takes no write costs its own picture only', async () => {
    const store = await newStore('The Menagerie');
    const made = await garments(store, LETTERED);
    const other = await newStore('The Shut Annex');
    await linkFile({ sourceMountPointId: store, sourcePath: 'Wardrobe/Bee.md', destMountPointId: other, destPath: 'Bee.md' });
    await repos().docMountPoints.update(other, { conversionStatus: 'converting' } as never);

    const { copy, told } = await beside('The Menagerie', store);
    await repos().docMountPoints.update(other, { conversionStatus: 'idle' } as never);

    expect(await right(copy, made)).toEqual(['Ant', 'Cat', 'Dog']);
    expect(told).toEqual([expect.stringMatching(new RegExp(`^Failed to repoint 1 of 4 Wardrobe pictures .*for ${made.get('Bee')!.id}\\.`))]);
  }, 240_000);

  it('a store that is itself being converted is refused whole, and told of once', async () => {
    const store = await newStore('The Closed Closet');
    const made = await garments(store, LETTERED);
    await repos().docMountPoints.update(store, { conversionStatus: 'converting' } as never);

    const { copy, told } = await beside('The Closed Closet', store);
    await repos().docMountPoints.update(store, { conversionStatus: 'idle' } as never);

    expect(await right(copy, made)).toEqual([]);
    expect(told).toEqual([expect.stringMatching(/^Failed to repoint 4 of 4 Wardrobe pictures .*converted/)]);
  }, 240_000);

  it('a write that fails part-way is told of by the garment it failed for', async () => {
    const store = await newStore('The Faulty Shelf');
    const made = await garments(store, LETTERED);
    const db = getRawMountIndexDatabase()!;
    const cat = made.get('Cat')!;
    // The restore brings the file back as it was; the write of its new picture fails.
    for (const when of ['INSERT', 'UPDATE']) {
      db.exec(`CREATE TRIGGER fail_cat_${when} BEFORE ${when} ON doc_mount_documents
        WHEN NEW.content LIKE '%${cat.id}%' AND NEW.content NOT LIKE '%${cat.picture}%' BEGIN SELECT RAISE(ABORT, 'the disk is unwell'); END`);
    }
    try {
      const { copy, told } = await beside('The Faulty Shelf', store);
      expect(await right(copy, made)).toEqual(['Ant', 'Bee', 'Dog']);
      expect(told).toEqual([expect.stringMatching(new RegExp(`^Failed to repoint 1 of 4 Wardrobe pictures .*for ${cat.id}\\.`))]);
      for (const title of ['Ant', 'Bee', 'Dog']) expect(told[0]).not.toContain(made.get(title)!.id);
    } finally {
      db.exec('DROP TRIGGER fail_cat_INSERT; DROP TRIGGER fail_cat_UPDATE');
    }
  }, 240_000);

  it.each([
    ['with its id in the file', true],
    ['with an id made from its place', false],
  ])('a garment hard-linked into two stores, %s, is right in both and nothing is said', async (_name, hasId) => {
    const names = [`The East Room ${hasId}`, `The West Room ${hasId}`];
    const stores = [await newStore(names[0]), await newStore(names[1])];
    const picture = await putPicture(stores[0], 'Wardrobe/images/shawl.bin');
    await writeDatabaseDocument(stores[0], 'Wardrobe/Shawl.md',
      `---\n${hasId ? `id: ${newId()}\n` : ''}title: Shawl\ntypes: [top]\nimageFileId: ${picture}\n---\n`);
    await linkFile({ sourceMountPointId: stores[0], sourcePath: 'Wardrobe/Shawl.md', destMountPointId: stores[1], destPath: 'Wardrobe/Shawl.md' });

    const { zipPath } = await createBackup(SINGLE_USER_ID);
    const { warnings } = await restore(zipPath, { mode: 'new-account' }).finally(() => fs.rmSync(zipPath, { force: true }));

    const copies = await Promise.all(names.map(async (name, i) => (await storesNamed(name)).find((one) => one.id !== stores[i])!.id));
    for (const copy of copies) {
      const [shawl] = await readMountItems(mountOf(copy));
      expect(pictureAt(shawl.imageFileId)).toEqual({ mountPointId: copies[0], bytes: pictureAt(picture)!.bytes });
    }
    expect(warnings.filter((warning) => copies.some((copy) => warning.includes(copy)) && /picture/.test(warning))).toEqual([]);
  }, 240_000);
});
