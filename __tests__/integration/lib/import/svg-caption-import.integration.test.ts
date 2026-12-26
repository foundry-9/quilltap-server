/**
 * A Files bundle's caption reaches an SVG the store keeps as a document, which
 * has no blob: when the bundle's own file is already here (Overwrite), and when
 * another file here holds the same contents. An SVG a Files bundle brings in
 * is kept as a document, as it was where it was exported (#1014). A real
 * instance.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { assembleExportFromStream } from '@/lib/import/quilltap-import-stream';
import { executeImport } from '@/lib/import/quilltap-import-service';

let instance: RealInstance;
const link = async (id: string) => (await getRepositories().docMountFileLinks.findByIdWithContent(id))!;
const uploadsLinks = async (mountPointId: string) => getRepositories().docMountFileLinks.findByMountPointId(mountPointId);

/** An SVG in Quilltap Uploads, kept as a document, filed with meta and no caption. */
async function fileSvg(filename: string, radius: number): Promise<string> {
  const { mountPointId } = (await getUserUploadsStore())!;
  const stored = await storeMountFile({
    mountPointId,
    relativePath: `imported/${filename}`,
    data: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="${radius}"/></svg>`),
    originalMimeType: 'image/svg+xml',
    originalFileName: filename,
    enqueueEmbedding: false,
  });
  expect(stored.kind).toBe('document');
  const { meta } = linkMetaFromFileRow({ category: 'IMAGE', source: 'UPLOADED', tags: [], linkedTo: [] } as never)!;
  await getRepositories().docMountLinkMeta.upsertLinkMeta(stored.linkId!, { meta });
  return stored.linkId!;
}

async function exportFile(id: string): Promise<any> {
  return assembleExportFromStream((async function* () {
    const selection = { type: 'files', scope: 'selected', selectedIds: [id], includeMemories: false } as any;
    for await (const record of streamExportRecords(selection)) yield JSON.parse(JSON.stringify(record));
  })() as any);
}

const importFile = (file: any, conflictStrategy: 'overwrite' | 'skip' | 'duplicate') =>
  executeImport(SINGLE_USER_ID, file, { conflictStrategy, includeMemories: false, includeRelatedEntities: false } as any);

beforeAll(async () => { instance = await startRealInstance('svg-caption-import'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

it('overwrites the caption of the SVG document it finds here', async () => {
  const id = await fileSvg('harbor.svg', 4);
  await getRepositories().docMountFileLinks.update(id, { description: 'The harbor' });
  const file = await exportFile(id);
  await getRepositories().docMountFileLinks.update(id, { description: 'Something else' });

  await importFile(file, 'overwrite');

  expect((await link(id)).description).toBe('The harbor');
});

it('captions an SVG document that already holds the same contents', async () => {
  const id = await fileSvg('lighthouse.svg', 5);
  await getRepositories().docMountFileLinks.update(id, { description: 'The lighthouse' });
  const file = await exportFile(id);
  // As from another instance: the bundle's id names nothing here.
  file.data.libraryFiles[0].id = crypto.randomUUID();
  await getRepositories().docMountFileLinks.update(id, { description: '' });
  const { mountPointId } = await link(id);
  const before = (await uploadsLinks(mountPointId)).length;

  await importFile(file, 'skip');

  expect(await uploadsLinks(mountPointId)).toHaveLength(before);
  expect((await link(id)).description).toBe('The lighthouse');
});

it('brings an SVG document in as a document, with its caption and meta (#1014)', async () => {
  const id = await fileSvg('causeway.svg', 6);
  await getRepositories().docMountFileLinks.update(id, { description: 'The causeway' });
  const file = await exportFile(id);
  const { mountPointId } = await link(id);
  const before = new Set((await uploadsLinks(mountPointId)).map((one) => one.id));

  const result = await importFile(file, 'duplicate');

  expect(result.warnings).toEqual([]);
  const added = (await uploadsLinks(mountPointId)).filter((one) => !before.has(one.id));
  expect(added).toEqual([
    expect.objectContaining({ fileType: 'txt', description: 'The causeway', originalFileName: 'causeway.svg', originalMimeType: 'image/svg+xml' }),
  ]);
  const document = await getRepositories().docMountDocuments.findByMountPointAndPath(mountPointId, added[0]!.relativePath);
  expect(document!.content).toBe('<svg xmlns="http://www.w3.org/2000/svg"><circle r="6"/></svg>');
  expect((await getRepositories().docMountLinkMeta.findByLinkIds([added[0]!.id])).get(added[0]!.id)).toMatchObject({ source: 'UPLOADED' });
});
