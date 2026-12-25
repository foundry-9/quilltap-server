/**
 * AI Import reads its source files from their links (refactor 4.17 Phase 8
 * part 2): an upload stored with no `files` row reaches the prompt under its
 * original name, and an id that names no link is left out with a warning.
 */

import { runAIImportStreaming } from '@/lib/services/ai-import.service';
import { createLLMProvider } from '@/lib/llm';
import { isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { extractFileContent } from '@/lib/services/file-content-extractor';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }));
jest.mock('@/lib/plugins/provider-registry', () => ({ providerRegistry: { isInitialized: jest.fn() } }));
jest.mock('@/lib/services/file-content-extractor', () => ({ extractFileContent: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const NOTES_LINK = {
  id: 'link-notes',
  fileId: 'content-1',
  mountPointId: 'mp-uploads',
  relativePath: 'imports/notes-1.txt',
  fileName: 'notes-1.txt',
  originalFileName: 'notes.txt',
  originalMimeType: 'text/plain',
  fileSizeBytes: 40,
};

function makeRepos() {
  return {
    connections: {
      findById: jest.fn().mockResolvedValue({ id: 'profile-1', userId: 'user-1', provider: 'TEST', modelName: 'm' }),
      findApiKeyByIdAndUserId: jest.fn(),
    },
    docMountFileLinks: {
      findByIdsWithContent: jest.fn(async (ids: string[]) => ids.filter((id) => id === NOTES_LINK.id).map(() => NOTES_LINK)),
    },
    docMountLinkMeta: {
      findByLinkIds: jest.fn(async () => new Map([[NOTES_LINK.id, { linkId: NOTES_LINK.id, category: 'DOCUMENT', source: 'UPLOADED', tags: [] }]])),
    },
    // No files row behind the upload: nothing may read one.
    files: {},
  } as unknown as RepositoryContainer;
}

describe('runAIImportStreaming — source files read from their links', () => {
  it('puts a row-less upload into the source context under its original name', async () => {
    const prompts: string[] = [];
    const sendMessage = jest.fn(async (params: { messages: Array<{ content: string }> }) => {
      prompts.push(params.messages.map((m) => m.content).join('\n'));
      return { content: prompts.length === 1 ? JSON.stringify({ name: 'Ada Marsh' }) : '{}', finishReason: 'stop' };
    });
    jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
    jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls: 1 });
    jest.mocked(extractFileContent).mockResolvedValue({ success: true, content: 'Ada keeps a bookshop in Bath.', contentType: 'text' });
    const repos = makeRepos();

    await runAIImportStreaming(
      { profileId: 'profile-1', sourceFileIds: ['link-notes', 'gone'], sourceText: '', includeMemories: false, includeChats: false } as never,
      'user-1',
      repos,
      () => {},
    );

    expect(extractFileContent).toHaveBeenCalledTimes(1);
    expect(jest.mocked(extractFileContent).mock.calls[0][0]).toMatchObject({ linkId: 'link-notes', link: NOTES_LINK });
    expect(prompts[0]).toContain('=== Source File: notes.txt ===');
    expect(prompts[0]).toContain('Ada keeps a bookshop in Bath.');
  });
});
