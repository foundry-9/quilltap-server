/**
 * An import with Skip does not put back a link between a project and a document
 * store that are both here already (refactor 5.1, S14.P6).
 *
 * A link of the file is made when this import wrote at least one of its two
 * ends. Overwrite and Duplicate write both, so they go on making it.
 *
 * A real instance: the rule is asked of what the importers say they wrote.
 */

import '../../../helpers/real-instance-mocks';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { executeImport } from '@/lib/import/quilltap-import-service';
import { getRepositories } from '@/lib/repositories/factory';

type Strategy = 'skip' | 'overwrite' | 'duplicate';
interface End { id: string; name: string }

const AT = '2026-01-05T10:00:00.000Z';

let instance: RealInstance | undefined;
let counter = 0;
/** A project and a store that are here, without a link between them. */
let project: End;
let store: End;

const repos = () => getRepositories();
const links = () => repos().projectDocMountLinks;

const newProject = async (name: string): Promise<End> =>
  repos().projects.create({ name, characterRoster: [], state: {} } as never);
const newStore = async (name: string): Promise<End> => repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never);
const elsewhere = (name: string): End => ({ id: crypto.randomUUID(), name });

/** A file with these projects and stores, and a link for each pair. */
function fileOf(projects: End[], stores: End[], pairs: Array<[End, End]>) {
  return {
    manifest: {
      format: 'quilltap-export', version: '1.0', exportType: 'document-stores', createdAt: AT, appVersion: '5.1.0', settings: {}, counts: {},
    },
    data: {
      projects: projects.map(({ id, name }) => ({ id, name, characterRoster: [], state: {}, createdAt: AT, updatedAt: AT })),
      mountPoints: stores.map(({ id, name }) => ({
        id, name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
        createdAt: AT, updatedAt: AT,
      })),
      folders: [], documents: [], blobs: [],
      projectLinks: pairs.map(([{ id: projectId }, { id: mountPointId }]) => ({ projectId, mountPointId })),
    },
  };
}
const bringIn = (file: ReturnType<typeof fileOf>, conflictStrategy: Strategy) =>
  executeImport(SINGLE_USER_ID, file as never, { conflictStrategy, includeMemories: false, includeRelatedEntities: false });

/** The ids of the stores linked to a project, its own store left out. */
async function linkedTo(projectId: string): Promise<string[]> {
  const own = (await repos().projects.findByIdRaw(projectId))?.officialMountPointId;
  return (await links().findByProjectId(projectId)).map((link) => link.mountPointId).filter((id) => id !== own).sort();
}
const projectNamed = async (name: string) => (await repos().projects.findAll()).find((row) => row.name === name)!;
const storeNamed = async (name: string) => (await repos().docMountPoints.findAll()).find((row) => row.name === name)!;

beforeAll(async () => { instance = await startRealInstance('project-links-skip', { template: true }); }, 240_000);
beforeEach(async () => {
  counter += 1;
  project = await newProject(`The Long Causeway ${counter}`);
  store = await newStore(`Tide Tables ${counter}`);
});
afterAll(async () => { await instance?.stop(); });

describe('under Skip', () => {
  it('a link that was removed here stays removed when its project and its store are both here', async () => {
    await links().link(project.id, store.id);
    await links().unlink(project.id, store.id);

    const result = await bringIn(fileOf([project], [store], [[project, store]]), 'skip');

    expect(result).toMatchObject({ success: true, skipped: { projects: 1 }, imported: { projects: 0, documentStores: 0 } });
    expect(result.warnings).toEqual([]);
    expect(await linkedTo(project.id)).toEqual([]);
    expect(result.imported.documentStoreProjectLinks).toBe(0);
  });

  it('of many links in one file, only those with a new end are made', async () => {
    const [newer, harbour] = [elsewhere(`Pilot Books ${counter}`), elsewhere(`The Harbour Wall ${counter}`)];
    const second = await newStore(`Lamp Logs ${counter}`);

    const result = await bringIn(
      fileOf([project, harbour], [store, second, newer], [[project, store], [project, second], [project, newer], [harbour, store]]),
      'skip',
    );

    expect(await linkedTo(project.id)).toEqual([newer.id]);
    expect(await linkedTo((await projectNamed(harbour.name)).id)).toEqual([store.id]);
    expect(result.imported.documentStoreProjectLinks).toBe(2);
  });

  it('guard: the link is made when the store is new', async () => {
    const newer = elsewhere(`Pilot Books ${counter}`);

    const result = await bringIn(fileOf([project], [newer], [[project, newer]]), 'skip');

    expect(result).toMatchObject({ success: true, skipped: { projects: 1 }, imported: { documentStores: 1, documentStoreProjectLinks: 1 } });
    expect(await linkedTo(project.id)).toEqual([newer.id]);
  });

  it('guard: the link is made when the project is new', async () => {
    const harbour = elsewhere(`The Harbour Wall ${counter}`);

    const result = await bringIn(fileOf([harbour], [store], [[harbour, store]]), 'skip');

    expect(result).toMatchObject({ success: true, imported: { projects: 1, documentStores: 0, documentStoreProjectLinks: 1 } });
    expect(await linkedTo((await projectNamed(harbour.name)).id)).toEqual([store.id]);
  });

  it('guard: a link that is here stays, whether the file has it or not', async () => {
    const second = await newStore(`Lamp Logs ${counter}`);
    await links().link(project.id, store.id);
    await links().link(project.id, second.id);
    const before = await links().findByProjectId(project.id);

    const result = await bringIn(fileOf([project], [store, second], [[project, store]]), 'skip');

    expect(result.imported.documentStoreProjectLinks).toBe(0);
    expect(await links().findByProjectId(project.id)).toEqual(before);
  });

  it('guard: a file without links makes none', async () => {
    const result = await bringIn(fileOf([project], [store], []), 'skip');

    expect(result.success).toBe(true);
    expect(await linkedTo(project.id)).toEqual([]);
  });
});

describe('under the other strategies', () => {
  it('guard: Overwrite makes the link between the two that are here', async () => {
    const result = await bringIn(fileOf([project], [store], [[project, store]]), 'overwrite');

    expect(result).toMatchObject({ success: true, imported: { projects: 1, documentStores: 1, documentStoreProjectLinks: 1 } });
    expect(await linkedTo(project.id)).toEqual([store.id]);
  });

  it('guard: Duplicate links the copy to the copy, and nothing to the originals', async () => {
    const result = await bringIn(fileOf([project], [store], [[project, store]]), 'duplicate');

    expect(result.imported.documentStoreProjectLinks).toBe(1);
    const copy = await projectNamed(`${project.name} (imported)`);
    expect(await linkedTo(copy.id)).toEqual([(await storeNamed(`${store.name} (imported)`)).id]);
    expect(await linkedTo(project.id)).toEqual([]);
  });
});

describe('guard: when something cannot be read', () => {
  it('a project that could not be read gets no link, and a warning names it', async () => {
    const newer = elsewhere(`Pilot Books ${counter}`);

    const { result, hits } = await whileReadsFail(
      getRawDatabase()!, (sql) => /\bFROM\s+"?projects"?/i.test(sql), () => bringIn(fileOf([project], [newer], [[project, newer]]), 'skip'), 1,
    );

    expect(hits).toBeGreaterThan(0);
    expect(result!.warnings).toContainEqual(expect.stringMatching(new RegExp(`^Failed to import project "${project.name}": `)));
    expect(result!.imported.documentStoreProjectLinks).toBe(0);
    expect(await linkedTo(project.id)).toEqual([]);
  });

  it('an import that cannot read which links are here makes none, and fails', async () => {
    const newer = elsewhere(`Pilot Books ${counter}`);

    const { result, hits } = await whileReadsFail(
      getRawMountIndexDatabase()!, (sql) => /\bFROM\s+"?project_doc_mount_links"?/i.test(sql),
      () => bringIn(fileOf([project], [newer], [[project, newer]]), 'skip'),
    );

    expect(hits).toBeGreaterThan(0);
    expect(result).toMatchObject({ success: false });
    expect(await linkedTo(project.id)).toEqual([]);
  });
});
