/**
 * The AI Wizard reads its source image and document from their links
 * (refactor 4.17 Phase 8 part 2): an upload stored with no `files` row is
 * described and extracted the same as one with a row, and an id that names
 * no link answers the same errors as before.
 */

import { runCharacterWizard, type WizardRequest } from '@/lib/services/character-wizard.service';
import { createLLMProvider } from '@/lib/llm';
import { isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { extractFileContent } from '@/lib/services/file-content-extractor';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }));
jest.mock('@/lib/plugins/provider-registry', () => ({ providerRegistry: { isInitialized: jest.fn() } }));
jest.mock('@/lib/services/file-content-extractor', () => ({ extractFileContent: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }));
jest.mock('@/lib/llm/connection-profile-utils', () => ({ profileSupportsMimeType: jest.fn(() => true) }));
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

function makeRepos() {
  const links = new Map<string, unknown>([[PORTRAIT_LINK.id, PORTRAIT_LINK], [LORE_LINK.id, LORE_LINK]]);
  return {
    connections: {
      findById: jest.fn().mockResolvedValue({ id: 'profile-1', userId: 'user-1', provider: 'TEST', modelName: 'm' }),
      findApiKeyById: jest.fn(),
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

  beforeEach(() => {
    calls = [];
    const sendMessage = jest.fn(async (params: (typeof calls)[number]) => {
      calls.push(params);
      return { content: 'A tall woman with ink-stained fingers.', finishReason: 'stop', usage: { promptTokens: 900, completionTokens: 10, totalTokens: 910 } };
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
});
