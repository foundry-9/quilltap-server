/**
 * The AI Wizard reads its source image and document from their links
 * (refactor 4.17 Phase 8 part 2): an upload stored with no `files` row is
 * described and extracted the same as one with a row, and an id that names
 * no link answers the same errors as before.
 */

import { randomBytes } from 'crypto';
import sharp from 'sharp';

import { runCharacterWizard, type WizardRequest } from '@/lib/services/character-wizard.service';
import { createLLMProvider } from '@/lib/llm';
import { isPluginSystemInitialized } from '@/lib/startup';
import { getAttachmentSupport, providerRegistry } from '@/lib/plugins/provider-registry';
import { logLLMCall } from '@/lib/services/llm-logging.service';
import { LLM_TRANSPORT_MAX_EDGE } from '@/lib/files/llm-image-budget';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { extractFileContent } from '@/lib/services/file-content-extractor';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }));
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { isInitialized: jest.fn() },
  getAttachmentSupport: jest.fn(),
}));
jest.mock('@/lib/services/file-content-extractor', () => ({ extractFileContent: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }));
jest.mock('@/lib/mount-index/read-file', () => ({ readMountFileBytes: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const PORTRAIT_LINK = {
  id: 'link-portrait',
  fileId: 'content-1',
  mountPointId: 'mp-uploads',
  relativePath: 'images/portrait.webp',
  fileName: 'portrait.webp',
  originalFileName: 'portrait.png',
  originalMimeType: 'image/png',
  fileSizeBytes: 12,
};

const LORE_LINK = {
  id: 'link-lore',
  fileId: 'content-2',
  mountPointId: 'mp-uploads',
  relativePath: 'imports/lore.md',
  fileName: 'lore.md',
  originalFileName: 'lore.md',
  originalMimeType: 'text/markdown',
  fileSizeBytes: 30,
};

const DRAWING_LINK = {
  ...PORTRAIT_LINK,
  id: 'link-drawing',
  relativePath: 'photos/drawing.svg',
  fileName: 'drawing.svg',
  originalFileName: 'drawing.svg',
  originalMimeType: 'image/svg+xml',
};

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const DECLARATIONS: Record<string, unknown> = {
  TEST: { supportsAttachments: true, supportedMimeTypes: IMAGE_TYPES },
  ANTHROPIC: { supportsAttachments: true, supportedMimeTypes: IMAGE_TYPES, maxBase64Size: 5 * 1024 * 1024 },
  OLLAMA: { supportsAttachments: false, supportedMimeTypes: [] },
};

const SEEING = { id: 'profile-1', name: 'Seeing', userId: 'user-1', provider: 'TEST', modelName: 'm', supportsImageUpload: true };

function makeRepos(...profiles: Array<Record<string, unknown>>) {
  const known = profiles.length > 0 ? profiles : [SEEING];
  const links = new Map<string, unknown>([PORTRAIT_LINK, LORE_LINK, DRAWING_LINK].map((link) => [link.id, link]));
  return {
    connections: {
      findById: jest.fn(async (id: string) => known.find((one) => one.id === id) ?? null),
      findApiKeyById: jest.fn(async (id: string) => ({ key_value: `secret-of-${id}` })),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => ids.map((id) => links.get(id)).filter(Boolean)),
    },
    docMountLinkMeta: { findByLinkIds: jest.fn(async () => new Map()) },
    characters: { findById: jest.fn() },
    // No files row behind either upload: nothing may read one.
    files: {},
  } as unknown as RepositoryContainer;
}

function request(overrides: Partial<WizardRequest>): WizardRequest {
  return {
    primaryProfileId: 'profile-1',
    characterName: 'Ada Marsh',
    existingData: {},
    background: '',
    fieldsToGenerate: ['description'],
    ...overrides,
  } as unknown as WizardRequest;
}

describe('the AI Wizard — source files read from their links', () => {
  let calls: Array<{ messages: Array<{ content: string; attachments?: Array<Record<string, unknown>> }> }>;

  let apiKeys: string[];
  /** Fields laid over the provider's answer to the image question. */
  let imageAnswer: Record<string, unknown>;

  beforeEach(() => {
    calls = [];
    apiKeys = [];
    imageAnswer = {};
    jest.mocked(logLLMCall).mockClear();
    jest.mocked(getAttachmentSupport).mockImplementation((name) => (DECLARATIONS[name] ?? null) as never);
    const sendMessage = jest.fn(async (params: (typeof calls)[number], apiKey: string) => {
      calls.push(params);
      apiKeys.push(apiKey);
      return { content: 'A tall woman with ink-stained fingers.', finishReason: 'stop', usage: { promptTokens: 900, completionTokens: 10, totalTokens: 910 }, ...(params.messages[0].attachments ? imageAnswer : {}) };
    });
    jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
    jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls: 1 });
    jest.mocked(readMountFileBytes).mockReset();
    jest.mocked(extractFileContent).mockReset();
  });

  it('describes an uploaded image read from its link', async () => {
    jest.mocked(readMountFileBytes).mockResolvedValue({ bytes: Buffer.from('portrait-png') } as never);

    const out = await runCharacterWizard(request({ sourceType: 'upload', imageId: 'link-portrait' } as never), 'user-1', makeRepos());

    expect(out.success).toBe(true);
    expect(readMountFileBytes).toHaveBeenCalledWith('mp-uploads', 'images/portrait.webp');
    const attachment = calls[0].messages[0].attachments?.[0];
    expect(attachment).toMatchObject({ id: 'link-portrait', filename: 'portrait.png', mimeType: 'image/webp' });
  });

  it('extracts an uploaded document read from its link', async () => {
    jest.mocked(extractFileContent).mockResolvedValue({ success: true, content: 'Ada keeps bees.', contentType: 'markdown' });

    const out = await runCharacterWizard(request({ sourceType: 'document', documentId: 'link-lore' } as never), 'user-1', makeRepos());

    expect(out.success).toBe(true);
    expect(jest.mocked(extractFileContent).mock.calls[0][0]).toMatchObject({ linkId: 'link-lore', link: LORE_LINK });
  });

  it('answers the same errors for ids that name no link', async () => {
    await expect(
      runCharacterWizard(request({ sourceType: 'upload', imageId: 'gone' } as never), 'user-1', makeRepos()),
    ).rejects.toThrow('Image not found');
    await expect(
      runCharacterWizard(request({ sourceType: 'document', documentId: 'gone' } as never), 'user-1', makeRepos()),
    ).rejects.toThrow('Document not found');
  });

  const describeImage = (repos = makeRepos(), overrides: Record<string, unknown> = {}) =>
    runCharacterWizard(request({ sourceType: 'gallery', imageId: 'link-portrait', characterId: 'char-1', ...overrides } as never), 'user-1', repos);
  const stored = (bytes: Buffer) => jest.mocked(readMountFileBytes).mockResolvedValue({ bytes } as never);
  const sentAttachment = () => calls[0].messages[0].attachments![0] as { mimeType: string; size: number; data: string };

  describe('a picture the model would not see (#1104)', () => {
    beforeEach(() => stored(Buffer.from('portrait-png')));

    it('refuses an SVG before any model is called', async () => {
      await expect(describeImage(makeRepos(), { imageId: 'link-drawing' })).rejects.toThrow('image/svg+xml');
      expect(calls).toHaveLength(0);
    });

    it('discards the answer when the plugin reports the picture as not sent', async () => {
      imageAnswer = { attachmentResults: { sent: [], failed: [{ id: 'link-portrait', error: 'Unsupported image type' }] } };
      await expect(describeImage()).rejects.toThrow(/never reached m.*Unsupported image type/);
      // The image question only: no field was written from the invented description.
      expect(calls).toHaveLength(1);
      expect(logLLMCall).toHaveBeenCalledTimes(1);
    });

    it('discards the answer when the model was billed for the text alone', async () => {
      imageAnswer = { usage: { promptTokens: 60, completionTokens: 10, totalTokens: 70 } };
      await expect(describeImage()).rejects.toThrow('never reached m');
      expect(calls).toHaveLength(1);
    });

    it("refuses a profile whose provider's plugin does not send pictures, first or second", async () => {
      const ollama = { ...SEEING, id: 'profile-2', name: 'Local', provider: 'OLLAMA' };
      await expect(describeImage(makeRepos({ ...ollama, id: 'profile-1' }))).rejects.toThrow('Vision profile required for image analysis');
      const blind = { ...SEEING, supportsImageUpload: false };
      await expect(describeImage(makeRepos(blind, ollama), { visionProfileId: 'profile-2' })).rejects.toThrow('"Local" cannot be shown pictures');
      await expect(
        describeImage(makeRepos(blind, { ...blind, id: 'profile-2', name: 'Blind' }), { visionProfileId: 'profile-2' }),
      ).rejects.toThrow('"Blind" cannot be shown pictures');
      expect(calls).toHaveLength(0);
    });

    it('asks the chosen vision profile, with its own key or none', async () => {
      const blind = { ...SEEING, supportsImageUpload: false, apiKeyId: 'first' };
      await describeImage(makeRepos(blind, { ...SEEING, id: 'profile-2', modelName: 'eyes' }), { visionProfileId: 'profile-2' });
      expect(calls[0]).toMatchObject({ model: 'eyes' });
      expect(apiKeys).toEqual(['', 'secret-of-first']);

      apiKeys.length = 0;
      await describeImage(makeRepos(blind, { ...SEEING, id: 'profile-2', apiKeyId: 'second' }), { visionProfileId: 'profile-2' });
      expect(apiKeys).toEqual(['secret-of-second', 'secret-of-first']);
    });

    it('still describes a WebP picture, logged under the character', async () => {
      const out = await describeImage();
      expect(out.success).toBe(true);
      expect(calls[1].messages[0].content).toContain('A tall woman with ink-stained fingers.');
      expect(jest.mocked(logLLMCall).mock.calls[0][0]).toMatchObject({ type: 'CHARACTER_WIZARD', characterId: 'char-1', connectionProfileId: 'profile-1' });
    });
  });

  describe('judging arrival by the size of the picture sent (#1104)', () => {
    const picture = (side: number) =>
      sharp({ create: { width: side, height: side, channels: 3, background: '#a06040' } }).webp().toBuffer();
    // The instruction's 273 characters at about 60 tokens, plus a 64px picture's five.
    const smallBill = { usage: { promptTokens: 65, completionTokens: 10, totalTokens: 75 } };

    it('keeps a genuine answer about a very small picture', async () => {
      stored(await picture(64));
      imageAnswer = smallBill;
      const out = await describeImage();
      expect(out.success).toBe(true);
      expect(calls[1].messages[0].content).toContain('A tall woman with ink-stained fingers.');
    });

    it.each([['sent as stored', 800], ['scaled down first', 1600]])('discards the same bill for a normal picture, %s', async (_label, side) => {
      stored(await picture(side));
      imageAnswer = smallBill;
      await expect(describeImage()).rejects.toThrow('never reached m');
      expect(calls).toHaveLength(1);
    });
  });

  describe('a large picture (#1105)', () => {
    const noise = (width: number, height: number) =>
      sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } }).webp({ quality: 90 }).toBuffer();

    it.each([
      ['over 5 MB', 'TEST', 2800, 2400, 5 * 1024 * 1024, Infinity],
      ['between 3.75 MB and 5 MB, for Anthropic', 'ANTHROPIC', 2600, 1900, 3.75 * 1024 * 1024, 5 * 1024 * 1024],
    ])('scales down a stored copy %s', async (_label, provider, width, height, least, most) => {
      const bytes = await noise(width, height);
      expect(bytes.length).toBeGreaterThan(least);
      expect(bytes.length).toBeLessThan(most);
      const before = Buffer.from(bytes);
      stored(bytes);

      const out = await describeImage(makeRepos({ ...SEEING, provider }));

      expect(out.success).toBe(true);
      const attachment = sentAttachment();
      const data = Buffer.from(attachment.data, 'base64');
      const { format, width: w, height: h } = await sharp(data).metadata();
      expect(attachment.mimeType).toBe('image/webp');
      expect(format).toBe('webp');
      expect(Math.max(w, h)).toBeLessThanOrEqual(LLM_TRANSPORT_MAX_EDGE);
      expect(attachment.size).toBe(data.length);
      expect(attachment.data.length).toBeLessThan(5 * 1024 * 1024);
      expect(bytes.equals(before)).toBe(true);
    }, 30_000);

    it('sends a small picture as it is stored', async () => {
      const bytes = await noise(64, 64);
      stored(bytes);
      await describeImage();
      expect(sentAttachment()).toMatchObject({ mimeType: 'image/webp', size: bytes.length, data: bytes.toString('base64') });
    });
  });
});
