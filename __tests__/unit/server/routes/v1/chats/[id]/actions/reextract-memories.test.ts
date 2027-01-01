/**
 * #242: "Re-extract memories" used to delete a chat's memories from the client
 * and only then ask the server to queue extraction, so a refusal (no
 * extraction profile, no turns) left the chat with nothing. The action now
 * refuses before anything is wiped, and the wipe and rebuild are one
 * MEMORY_REGENERATE_CHAT job.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('../../../../../../../helpers/memory-setting-getters').memorySettingGetters(),
}));

jest.mock('@/lib/background-jobs', () => ({
  enqueueMemoryExtractionBatch: jest.fn(),
  enqueueMemoryRegenerateChat: jest.fn(async () => 'job-1'),
  ensureProcessorRunning: jest.fn(),
}));

jest.mock('@/lib/memory/extraction', () => ({
  buildExtractionContext: jest.fn(),
  ExtractionContextError: class extends Error {},
  resolveChatExtractionProfileId: jest.fn(),
  runExtractionDryRun: jest.fn(),
  toExtractedCandidate: jest.fn(),
}));

jest.mock('@/lib/services/chat-message/turn-transcript', () => ({
  ...jest.requireActual('@/lib/services/chat-message/turn-transcript'),
  loadChatMessageEvents: jest.fn(),
}));

jest.mock('@/lib/memory/retire', () => ({
  retireChatMemories: jest.fn(),
}));

import { handleQueueMemories, handleReextractMemories } from '@/server/routes/v1/chats/[id]/actions/memories';
import { enqueueMemoryExtractionBatch, enqueueMemoryRegenerateChat, ensureProcessorRunning } from '@/lib/background-jobs';
import { resolveChatExtractionProfileId } from '@/lib/memory/extraction';
import { loadChatMessageEvents } from '@/lib/services/chat-message/turn-transcript';
import { retireChatMemories } from '@/lib/memory/retire';
import { InvalidSettingError } from '@/lib/instance-settings/errors';
import { useFakeRepositories, type FakeRepositories } from '../../../../../../../helpers/fake-repositories';
import { damageMemorySetting, MEMORY_SETTING_NAMES, settingsGroupOf } from '../../../../../../../helpers/memory-setting-getters';

const enqueueRegenerate = enqueueMemoryRegenerateChat as jest.Mock;
const resolveProfile = resolveChatExtractionProfileId as jest.Mock;
const loadMessages = loadChatMessageEvents as jest.Mock;
const retire = retireChatMemories as jest.Mock;

const CHAT_ID = '11111111-1111-4111-8111-111111111111';
const PROFILE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const chat = { id: CHAT_ID, chatType: 'roleplay', participants: [] } as any;
const ctx = { user: { id: 'user-1' }, repos: {} } as any;
const req = new Request(`http://localhost/api/v1/chats/${CHAT_ID}?action=reextract-memories`, { method: 'POST' });

const MESSAGES = [
  { id: 'msg-1', type: 'message', role: 'USER', content: 'Where is the map?', createdAt: '2026-10-12T10:00:00.000Z' },
  { id: 'msg-2', type: 'message', role: 'ASSISTANT', content: 'Sewn into my coat.', participantId: 'p-1', createdAt: '2026-10-12T10:00:05.000Z' },
];

beforeEach(() => {
  jest.clearAllMocks();
});

describe('reextract-memories', () => {
  it('refuses with 400 and wipes nothing when there is no extraction profile', async () => {
    resolveProfile.mockResolvedValue(null);
    loadMessages.mockResolvedValue(MESSAGES);

    const res = await handleReextractMemories(req, CHAT_ID, chat, ctx);

    expect(res.status).toBe(400);
    expect(enqueueRegenerate).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it('refuses with 400 and wipes nothing when the chat has no turns', async () => {
    resolveProfile.mockResolvedValue(PROFILE_ID);
    loadMessages.mockResolvedValue([]);

    const res = await handleReextractMemories(req, CHAT_ID, chat, ctx);

    expect(res.status).toBe(400);
    expect(enqueueRegenerate).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it.each(MEMORY_SETTING_NAMES)('refuses with 409 and queues nothing while %s is damaged (S1.P14)', async (setting) => {
    resolveProfile.mockResolvedValue(PROFILE_ID);
    loadMessages.mockResolvedValue(MESSAGES);
    damageMemorySetting(setting);

    const res = await handleReextractMemories(req, CHAT_ID, chat, ctx);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain(`${settingsGroupOf(setting)} in Settings`);
    expect(enqueueRegenerate).not.toHaveBeenCalled();
  });

  // No seat has a profile, so the background model's names one, and that read meets the damage first.
  it.each([
    ['reextract-memories', handleReextractMemories],
    ['queue-memories', handleQueueMemories],
  ])('%s refuses with the same 409 when the profile itself cannot be told (S1.P15)', async (_action, handle) => {
    resolveProfile.mockRejectedValue(new InvalidSettingError('cheapLLMSettings', 40, ['strategy']));
    loadMessages.mockResolvedValue(MESSAGES);

    const res = await handle(req, CHAT_ID, chat, ctx);

    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('under Connections in Settings');
    expect(enqueueRegenerate).not.toHaveBeenCalled();
    expect(enqueueMemoryExtractionBatch).not.toHaveBeenCalled();
  });

  it('queues one wipe-and-rebuild job with the resolved profile', async () => {
    resolveProfile.mockResolvedValue(PROFILE_ID);
    loadMessages.mockResolvedValue(MESSAGES);

    const res = await handleReextractMemories(req, CHAT_ID, chat, ctx);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(enqueueRegenerate).toHaveBeenCalledTimes(1);
    expect(enqueueRegenerate).toHaveBeenCalledWith({ chatId: CHAT_ID, connectionProfileId: PROFILE_ID });
    expect(ensureProcessorRunning).toHaveBeenCalled();
    expect(body).toMatchObject({ success: true, chatId: CHAT_ID, jobId: 'job-1', turnCount: 1 });
    // The wipe belongs to the job, never the request.
    expect(retire).not.toHaveBeenCalled();
  });

  describe('the profile, from the seats as they are (L126)', () => {
    const seat = (connectionProfileId: string, over: object = {}) =>
      ({ id: `seat-${connectionProfileId}`, type: 'CHARACTER', controlledBy: 'llm', status: 'active', connectionProfileId, ...over });
    const withSeats = (...participants: object[]) => ({ ...chat, participants }) as any;
    let repos: FakeRepositories;
    const withProfiles = (profiles: object[]) => {
      repos.mocks.connections.findAll.mockResolvedValue(profiles as never);
      repos.mocks.connections.findAllOrThrow.mockResolvedValue(profiles as never);
      repos.mocks.connections.findById.mockImplementation((async (id: string) =>
        (profiles as Array<{ id: string }>).find((p) => p.id === id) ?? null) as never);
    };
    const profile = (id: string, over: object = {}) => ({ id, provider: 'OPENAI', modelName: 'small', parameters: {}, ...over });

    beforeEach(() => {
      resolveProfile.mockImplementation(jest.requireActual('@/lib/memory/extraction').resolveChatExtractionProfileId);
      loadMessages.mockResolvedValue(MESSAGES);
      repos = useFakeRepositories();
      withProfiles([profile('first'), profile('second')]);
    });

    it.each([
      ['reextract-memories', handleReextractMemories, () => enqueueRegenerate.mock.calls[0]?.[0].connectionProfileId],
      ['queue-memories', handleQueueMemories, () => jest.mocked(enqueueMemoryExtractionBatch).mock.calls[0]?.[1]],
    ])('%s passes over a seat whose profile is gone', async (_action, handle, queuedOn) => {
      jest.mocked(enqueueMemoryExtractionBatch).mockResolvedValue(['job-1']);
      const res = await handle(req, CHAT_ID, withSeats(seat('gone'), seat('second')), ctx);
      expect(res.status).toBe(200);
      expect(queuedOn()).toBe('second');
    });

    it('passes over a seat that was removed or is away', async () => {
      await handleReextractMemories(req, CHAT_ID, withSeats(seat('first', { status: 'removed' }), seat('first', { status: 'absent' }), seat('second')), ctx);
      expect(enqueueRegenerate).toHaveBeenCalledWith({ chatId: CHAT_ID, connectionProfileId: 'second' });
    });

    it('takes the default profile when no seat has a live one', async () => {
      withProfiles([profile('first'), profile('second', { isDefault: true })]);
      await handleReextractMemories(req, CHAT_ID, withSeats(seat('gone')), ctx);
      expect(enqueueRegenerate).toHaveBeenCalledWith({ chatId: CHAT_ID, connectionProfileId: 'second' });
    });

    it('refuses with 400 and queues nothing when there is no profile at all', async () => {
      withProfiles([]);
      const res = await handleReextractMemories(req, CHAT_ID, withSeats(seat('gone')), ctx);
      expect(res.status).toBe(400);
      expect(enqueueRegenerate).not.toHaveBeenCalled();
    });

    it('does not take profiles that cannot be read for profiles that are gone', async () => {
      repos.failReads('connections', 'findAll', 'findAllOrThrow', 'findById');
      await expect(handleReextractMemories(req, CHAT_ID, withSeats(seat('first')), ctx)).rejects.toMatchObject({ code: 'READ_FAILED' });
      expect(enqueueRegenerate).not.toHaveBeenCalled();
    });
  });
});
