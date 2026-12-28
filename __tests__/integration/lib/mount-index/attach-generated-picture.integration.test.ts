/**
 * Attaching a store's picture to a chat describes it from what is already on
 * file before it asks a vision model (#903). A real instance, the real
 * repositories, route handler and description lookup; only the request to the
 * vision model is a stand-in.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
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

jest.mock('@/lib/services/markdown-renderer.service', () => ({
  renderMarkdownToHtml: jest.fn(async () => ''),
  canPreRenderMessage: () => false,
}));

jest.mock('@/lib/llm/vision-request', () => ({
  ...jest.requireActual('@/lib/llm/vision-request'),
  resolveVisionProfile: jest.fn(async () => ({
    id: '00000000-0000-4000-8000-000000000072', name: 'Describer', provider: 'OPENAI', modelName: 'stand-in',
    parameters: {},
  })),
  sendVisionRequest: jest.fn(async () => ({
    ok: true,
    response: { content: 'A plain coloured square', finishReason: 'stop' },
  })),
}));

import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { sendVisionRequest } from '@/lib/llm/vision-request';
import { POST as ATTACH } from '@/server/routes/v1/chats/[id]/files/route';

const CHAT = '00000000-0000-4000-8000-000000000070';
const PROMPT = 'A brass orrery on a walnut desk, lamplight, oil painting';

let instance: RealInstance;
let storeId: string;

/** Store an uncaptioned raster picture; the colour keeps each one's bytes its own. */
async function putPicture(relativePath: string, background: string): Promise<string> {
  const data = await sharp({ create: { width: 8, height: 8, channels: 3, background } }).webp().toBuffer();
  const stored = await storeMountFile({
    mountPointId: storeId, relativePath, data, originalMimeType: 'image/webp',
    originalFileName: relativePath.split('/').pop()!, enqueueEmbedding: false,
  });
  expect(stored.kind).toBe('blob');
  return stored.linkId!;
}

/** Attach through the route; answers the Librarian's announcement. */
async function attach(relativePath: string): Promise<string> {
  const res = await ATTACH(
    new Request(`http://localhost:3000/api/v1/chats/${CHAT}/files?action=attach-mount-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mountPointId: storeId, relativePath }),
    }),
    { params: Promise.resolve({ id: CHAT }) },
  );
  expect(res.status).toBe(200);
  const body = await res.json() as { announcement: { id: string } };
  const events = await getRepositories().chats.getMessages(CHAT);
  return (events.find((e) => (e as { id?: string }).id === body.announcement.id) as { content: string }).content;
}

const captionAt = async (relativePath: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointAndPath(storeId, relativePath))!.description ?? '';

beforeAll(async () => {
  instance = await startRealInstance('attach-generated-picture');
  const repos = getRepositories();
  if (!(await repos.users.findById(SINGLE_USER_ID))) {
    await repos.users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  storeId = (await repos.docMountPoints.create({
    name: 'Pictures', basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
    enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  await repos.chats.create({ userId: SINGLE_USER_ID, title: 'T', participants: [], tags: [] } as never, { id: CHAT } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(() => {
  jest.mocked(sendVisionRequest).mockClear();
});

describe('attaching an uncaptioned picture from a store', () => {
  it('announces a generated one with its prompt, asks no vision model, and leaves its caption empty', async () => {
    const linkId = await putPicture('generated/orrery.webp', '#805020');
    await getRepositories().docMountLinkMeta.upsertLinkMeta(linkId, {
      meta: { category: 'IMAGE', source: 'GENERATED', generationPrompt: PROMPT },
    });

    expect(await attach('generated/orrery.webp')).toContain(PROMPT);
    expect(await attach('generated/orrery.webp')).toContain(PROMPT);

    expect(sendVisionRequest).not.toHaveBeenCalled();
    expect(await captionAt('generated/orrery.webp')).toBe('');
  });

  it('asks the vision model once about one with nothing on file, and keeps the answer as its caption', async () => {
    await putPicture('uploads/square.webp', '#204080');

    expect(await attach('uploads/square.webp')).toContain('A plain coloured square');
    expect(await captionAt('uploads/square.webp')).toBe('A plain coloured square');
    expect(await attach('uploads/square.webp')).toContain('A plain coloured square');

    expect(sendVisionRequest).toHaveBeenCalledTimes(1);
  });
});

describe('attaching a file that is closed to characters', () => {
  const post = (relativePath: string) => ATTACH(
    new Request(`http://localhost:3000/api/v1/chats/${CHAT}/files?action=attach-mount-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mountPointId: storeId, relativePath }),
    }),
    { params: Promise.resolve({ id: CHAT }) },
  );
  const keepText = (relativePath: string, text: string) => storeMountFile({
    mountPointId: storeId, relativePath, data: Buffer.from(text), originalMimeType: 'text/markdown',
    originalFileName: relativePath.split('/').pop()!, enqueueEmbedding: false,
  });

  it('is refused with the reason, posts no Librarian note, and an open file beside it is attached', async () => {
    await keepText('Letters/sealed.md', '---\ncharacter_read: false\n---\nThe harbormaster lied.\n');
    await keepText('Letters/open.md', 'The tide turns at four.\n');
    await putPicture('Disguises/portrait.webp', '#804020');
    const told = async () => (await getRepositories().chats.getMessages(CHAT)).length;
    const before = await told();

    for (const closed of ['Letters/sealed.md', 'Disguises/portrait.webp']) {
      const res = await post(closed);
      expect(res.status).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('closed to characters');
    }
    expect(await told()).toBe(before);
    expect(sendVisionRequest).not.toHaveBeenCalled();

    expect((await post('Letters/open.md')).status).toBe(200);
    expect(await told()).toBe(before + 1);
  });
});
