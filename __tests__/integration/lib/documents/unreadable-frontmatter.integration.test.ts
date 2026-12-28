/**
 * The character's front matter tools on a file whose block is there and cannot
 * be read. Reading said "No frontmatter found", which invited an update, and the
 * update deleted every property the block held. A real instance, both kinds of
 * store and the real tools.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { readDocument, writeDocument } from '@/lib/documents/core';
import { resolveOperatorDocPathInStore } from '@/lib/documents/operator-doc-actions';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

let instance: RealInstance;
let root: string;

beforeAll(async () => {
  instance = await startRealInstance('unreadable-frontmatter');
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'unreadable-frontmatter-'));
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

describe.each(['database', 'filesystem'] as const)('in a %s store', (mountType) => {
  let store: string;
  const use = (tool: string, input: object) => executeDocEditTool(
    tool, { scope: 'document_store', mount_point: store, path: 'inn.md', ...input }, { userId: 'user-1', operatorOverride: true } as never);
  const place = () => resolveOperatorDocPathInStore(store, 'inn.md');
  const put = async (content: string) => { await writeDocument(await place(), content); };
  const text = async () => (await readDocument(await place())).content;

  beforeAll(async () => {
    store = (await getRepositories().docMountPoints.create({
      name: `Inns (${mountType})`, basePath: mountType === 'database' ? '' : root, mountType, storeType: 'documents',
      includePatterns: [], excludePatterns: [], enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
      conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
    } as never)).id;
  });

  it.each([
    ['one YAML error', '---\nowner: Tobias\ntitle: The Inn: a tale\n---\nThe kettle is on.\n', 'line 3'],
    ['prose between two rules', '---\nIt rained all night.\n---\nThe kettle is on.\n', 'line 2'],
    ['no closing line', '---\nowner: Tobias\n\nThe kettle is on.\n', 'no closing'],
  ])('a block with %s is said to be there, and no update changes it', async (_what, content, where) => {
    await put(content);

    const read = await use('doc_read_frontmatter', {});
    expect(read).toMatchObject({ success: false, error: expect.stringContaining(where) });
    expect(read.error).not.toContain('No frontmatter found');

    for (const replace_all of [false, true]) {
      expect(await use('doc_update_frontmatter', { updates: { status: 'done' }, replace_all }))
        .toMatchObject({ success: false, error: expect.stringContaining('Nothing was changed') });
      expect(await text()).toBe(content);
    }
  });

  it('a file whose block was put right, or that has none, is updated as before', async () => {
    await put('---\nowner: Tobias\ntitle: "The Inn: a tale"\n---\nThe kettle is on.\n');
    expect(await use('doc_update_frontmatter', { updates: { status: 'done' } })).toMatchObject({ success: true });
    expect(await use('doc_read_frontmatter', {})).toMatchObject({
      success: true, result: { frontmatter: { owner: 'Tobias', title: 'The Inn: a tale', status: 'done' } },
    });

    await put('The kettle is on.\n');
    expect(await use('doc_read_frontmatter', {})).toMatchObject({ success: true, result: { frontmatter: null } });
    expect(await use('doc_update_frontmatter', { updates: { status: 'done' } })).toMatchObject({ success: true });
    expect(await text()).toBe('---\nstatus: done\n---\nThe kettle is on.\n');
  });
});
