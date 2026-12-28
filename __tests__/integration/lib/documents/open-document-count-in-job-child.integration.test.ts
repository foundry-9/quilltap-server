/**
 * The open-document sweep says how many documents it moved in the job child too,
 * where an update is only buffered and answers nothing. A real instance.
 */

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { sweepChatDocumentsAfterFolderMove, sweepChatDocumentsAfterMove } from '@/lib/documents/core';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';

let instance: RealInstance;
let root: string;

const makeStore = async (name: string, basePath: string) => (await getRepositories().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

beforeAll(async () => {
  instance = await startRealInstance('open-document-count');
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'open-document-count-')));
}, 240_000);

afterAll(async () => {
  await instance?.stop();
  await fs.rm(root, { recursive: true, force: true });
});

it.each(['filesystem', 'database'])('counts the documents it moves in a %s store', async (kind) => {
  const mountPoint = await makeStore(`Harbor ${kind}`, kind === 'filesystem' ? root : '');
  const store = { scope: 'document_store', mountPoint, mountPointId: mountPoint };
  for (const filePath of ['drafts/pier.md', 'notes/quay.md']) {
    await getRepositories().chatDocuments.openDocument(randomUUID(), { filePath, scope: 'document_store', mountPoint });
  }

  const before = process.env.QUILLTAP_JOB_CHILD;
  process.env.QUILLTAP_JOB_CHILD = '1';
  try {
    await runWithJobScope(`job-${kind}`, async () => {
      const repos = getChildRepositoriesProxy();
      expect(await sweepChatDocumentsAfterMove({ ...store, oldFilePath: 'drafts/pier.md', newFilePath: 'kept/pier.md' }, { repos })).toBe(1);
      expect(await sweepChatDocumentsAfterFolderMove({ ...store, oldFolderPath: 'notes', newFolderPath: 'kept' }, { repos })).toBe(1);
      expect(await sweepChatDocumentsAfterMove({ ...store, oldFilePath: 'drafts/none.md', newFilePath: 'kept/none.md' }, { repos })).toBe(0);
      flushPendingWrites();
    });
  } finally {
    if (before === undefined) delete process.env.QUILLTAP_JOB_CHILD;
    else process.env.QUILLTAP_JOB_CHILD = before;
    __resetProxyCacheForTesting();
  }
});
