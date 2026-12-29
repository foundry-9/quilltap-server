/**
 * No picture goes out without guidance that could not be read (refactor 5.1,
 * S1.P16, L022), whichever read on the way to it fails. Each read the maker of
 * the prompt makes is failed in turn, on a real instance, with the driver's
 * disk error. If the picture is made all the same, its prompt was crafted with
 * the project's look and the character's depiction guidelines.
 */

jest.mock('@/lib/llm/plugin-factory', () => ({ createImageProvider: jest.fn() }));
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  ...jest.requireActual('@/lib/memory/cheap-llm-tasks'),
  craftImagePrompt: jest.fn(),
  craftStoryBackgroundPrompt: jest.fn(),
}));
jest.mock('@/lib/image-gen/appearance-resolution', () => ({
  ...jest.requireActual('@/lib/image-gen/appearance-resolution'),
  resolveCharacterAppearances: jest.fn(),
}));
jest.unmock('@/lib/embedding/vector-store');
jest.unmock('@/lib/file-storage/character-vault-bridge');

import '../../../helpers/real-instance-mocks';
import { whileReadsFail } from '../../../helpers/failing-reads';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { AURORA_AESTHETICS_FILENAME, DEPICTION_GUIDELINES_FILENAME, LANTERN_AESTHETICS_FILENAME } from '@/lib/image-gen/aesthetic';
import { createImageProvider } from '@/lib/llm/plugin-factory';
import { craftImagePrompt, craftStoryBackgroundPrompt } from '@/lib/memory/cheap-llm-tasks';
import { resolveCharacterAppearances } from '@/lib/image-gen/appearance-resolution';
import { prepareScenePicture } from '@/lib/services/scene-picture/prepare';
import { executeImageGenerationTool } from '@/lib/tools/handlers/image-generation-handler';
import { SINGLE_USER_ID } from '@/lib/auth/single-user';

let instance: RealInstance;
let zed: string;
let chatId: string;
let imageProfileId: string;
const seatId = crypto.randomUUID();
const repos = () => getRepositories();
const generateImage = jest.fn();

const GUIDANCE = {
  sceneAesthetic: 'Woodcut.',
  characterAesthetic: 'Long shadows.',
  depictionGuidelines: [{ characterName: 'Zed', content: 'Always with the scar.' }],
};

beforeAll(async () => {
  instance = await startRealInstance('picture-guidance', { template: true });
  await repos().connections.create({ name: 'A Quiet Profile', provider: 'OPENAI', modelName: 'gpt-4o', parameters: {}, isDefault: true } as never);
  const key = await repos().connections.createApiKey({ label: 'Easel', provider: 'OPENAI', key_value: 'not-a-key', isActive: true } as never);
  imageProfileId = (await repos().imageProfiles.create({
    name: 'Magic Lantern', provider: 'OPENAI', apiKeyId: key.id, baseUrl: null, modelName: 'gpt-image-1', parameters: {}, isDefault: true, tags: [],
  } as never)).id;
  zed = (await repos().characters.create({ name: 'Zed', description: 'Of the company.' } as never)).id;
  const vault = (await repos().characters.findByIdRaw(zed))!.characterDocumentMountPointId!;
  await writeDatabaseDocument(vault, DEPICTION_GUIDELINES_FILENAME, 'Always with the scar.');
  const project = (await repos().projects.create({ name: 'Harbour plays' } as never)).id;
  const store = (await repos().projects.findByIdRaw(project))!.officialMountPointId!;
  await writeDatabaseDocument(store, LANTERN_AESTHETICS_FILENAME, 'Woodcut.');
  await writeDatabaseDocument(store, AURORA_AESTHETICS_FILENAME, 'Long shadows.');
  await writeDatabaseDocument((await getGeneralMountPointId())!, LANTERN_AESTHETICS_FILENAME, 'Oil paint.');
  const now = new Date().toISOString();
  chatId = (await repos().chats.create({
    title: 'The Long Lamp', projectId: project,
    participants: [{ id: seatId, type: 'CHARACTER', characterId: zed, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: now, updatedAt: now }],
  } as never)).id;
}, 240_000);
afterAll(async () => { await instance?.stop(); });

beforeEach(() => {
  // The painter is asked, and that is all this suite wants to know.
  generateImage.mockRejectedValue(new Error('the painter is out'));
  (createImageProvider as jest.Mock).mockImplementation(() => ({ generateImage }));
  (craftImagePrompt as jest.Mock).mockResolvedValue({ success: true, result: 'CRAFTED' });
  (craftStoryBackgroundPrompt as jest.Mock).mockResolvedValue({ success: true, result: 'CRAFTED' });
  (resolveCharacterAppearances as jest.Mock).mockResolvedValue({ appearances: [], llmResolved: true });
});

const DATABASES = { main: () => getRawDatabase()!, 'mount index': () => getRawMountIndexDatabase()! };

/** The statements whose failure let a picture out with other guidance than `GUIDANCE`. */
async function leaks(database: keyof typeof DATABASES, work: () => Promise<unknown>, craftedFor: () => unknown): Promise<string[]> {
  const found = new Set<string>();
  for (let nth = 1; ; nth++) {
    generateImage.mockClear();
    (craftImagePrompt as jest.Mock).mockClear();
    (craftStoryBackgroundPrompt as jest.Mock).mockClear();
    const { hits, failed } = await whileReadsFail(DATABASES[database](), () => true, work, nth);
    if (hits < nth) {
      expect(nth).toBeGreaterThan(5);
      return [...found];
    }
    const crafted = craftedFor();
    if (crafted === null) continue;
    try {
      expect(crafted).toMatchObject(GUIDANCE);
    } catch {
      found.add(failed!.replace(/\s+/g, ' ').slice(0, 120));
    }
  }
}

/** What the prompt was crafted from; undefined when a picture was asked for with none; null when none was. */
const toolPicture = () => (generateImage.mock.calls.length === 0 ? null : (craftImagePrompt as jest.Mock).mock.calls[0]?.[0]);
const scenePicture = () => (craftStoryBackgroundPrompt as jest.Mock).mock.calls[0]?.[0] ?? null;

describe.each(['main', 'mount index'] as const)('whichever read of the %s database fails', (database) => {
  it.each(['{{Zed}}', '{{me}}'])('generate_image never paints %s without the guidance', async (who) => {
    const paint = () => executeImageGenerationTool(
      { prompt: `${who} at dusk` },
      { userId: SINGLE_USER_ID, profileId: imageProfileId, chatId, callingParticipantId: seatId },
    );
    await paint();
    expect(toolPicture()).toMatchObject(GUIDANCE);
    expect(await leaks(database, paint, toolPicture)).toEqual([]);
  }, 120_000);

  it('a scene is never crafted without the guidance', async () => {
    const chat = (await repos().chats.findById(chatId))!;
    const imageProfile = (await repos().imageProfiles.findById(imageProfileId))!;
    const prepare = () => prepareScenePicture({ chat, imageProfile, imageApiKey: 'not-a-key', characterIds: [zed], sceneContext: 'The harbour' });
    await prepare();
    expect(scenePicture()).toMatchObject(GUIDANCE);
    expect(await leaks(database, prepare, scenePicture)).toEqual([]);
  }, 120_000);
});

it('says what could not be read, and never the database\'s words, when no document can be read', async () => {
  const outcome = await whileReadsFail(getRawMountIndexDatabase()!, (sql) => /JOIN doc_mount_documents/.test(sql), () => executeImageGenerationTool(
    { prompt: '{{Zed}} at dusk' }, { userId: SINGLE_USER_ID, profileId: imageProfileId, chatId },
  ));
  expect(outcome.result).toMatchObject({ success: false, code: 'GUIDANCE_UNREADABLE', message: expect.stringContaining('could not be read') });
  expect(JSON.stringify(outcome.result)).not.toContain('disk I/O error');
  expect(generateImage).not.toHaveBeenCalled();
});
