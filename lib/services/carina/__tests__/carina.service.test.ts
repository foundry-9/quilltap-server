/**
 * Unit tests for Carina's core service: `runCarinaQuery`.
 *
 * jest.setup.ts already globally mocks:
 *   - `@/lib/repositories/factory` (getRepositories)
 *   - `@/lib/database/manager`
 *   - LLM providers (openai, @anthropic-ai/sdk)
 *   - file-storage bridges
 *
 * We configure per-test via jest.mocked(...) in beforeEach — no re-mocking.
 * Additional module-level mocks below follow the repo convention:
 * BARE factory functions with jest.mocked wiring in beforeEach.
 *
 * NOTE: `postCarinaResponse` is mocked here (writer.ts). Testing that the
 * REAL writer sets systemSender:'carina' on the message is out of scope for
 * this suite — we assert only the arguments passed to the mock.
 */

// ── Subject ───────────────────────────────────────────────────────────────────
import { runCarinaQuery } from '../carina.service';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import { getRepositories } from '@/lib/repositories/factory';

jest.mock('@/lib/chat/context/system-prompt-builder', () => ({
  buildIdentityStack: jest.fn(),
}));

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  buildTools: jest.fn(),
  streamMessage: jest.fn(),
}));

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: jest.fn(),
  processToolCalls: jest.fn(),
  createToolContext: jest.fn(),
}));

jest.mock('@/lib/plugins/provider-registry', () => ({
  ...jest.requireActual('@/lib/plugins/provider-registry'),
  supportsCapability: jest.fn(),
}));

jest.mock('../writer', () => ({
  postCarinaResponse: jest.fn(),
}));

jest.mock('@/lib/memory/recall/search', () => ({
  searchMemories: jest.fn(),
}))
jest.mock('@/lib/memory/recall/deliver', () => ({
  stampAccessed: jest.fn(),
}));

jest.mock('@/lib/memory/recall/render', () => ({
  renderRelevant: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueCarinaMemoryExtraction: jest.fn(),
}));

jest.mock('@/lib/services/brahma-console/one-shot.service', () => ({
  runBrahmaQuery: jest.fn(),
}));

// The agent-run registry is real; only its announcements are stubbed.
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

// ── Imports (after mocks) ─────────────────────────────────────────────────────
import { buildIdentityStack } from '@/lib/chat/context/system-prompt-builder';
import { listAgentRuns, __resetAgentRunsForTests } from '@/lib/agent-runs/registry';
import { encodeFrame } from '@/lib/chat/stream-frames';
import {
  buildTools,
  streamMessage,
} from '@/lib/services/chat-message/streaming.service';
import {
  detectToolCallsInResponse,
  processToolCalls,
  createToolContext,
} from '@/lib/services/chat-message/tool-execution.service';
import { providerRegistry, supportsCapability } from '@/lib/plugins/provider-registry';
import { postCarinaResponse } from '../writer';
import { searchMemories } from '@/lib/memory/recall/search';
import { renderRelevant } from '@/lib/memory/recall/render';
import { enqueueCarinaMemoryExtraction } from '@/lib/background-jobs/queue-service';
import { runBrahmaQuery } from '@/lib/services/brahma-console/one-shot.service';
import { runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control';
import { fitRequestToWindow } from '@/lib/services/chat-message/turn-fit';
import { BRAHMA_CARINA_ANSWERER_ID } from '../brahma-answerer';
import { wordlessAssistantTurns } from '@/__tests__/helpers/wordless-assistant-turns';

// ── Fixtures ──────────────────────────────────────────────────────────────────

const MOCK_CHARACTER = {
  id: 'char-1',
  name: 'Aria',
  canBeCarina: true,
  createdAt: '2024-01-01T00:00:00.000Z',
  scenarios: [],
  defaultScenarioId: null,
  defaultSystemPromptId: null,
  defaultConnectionProfileId: null,
  defaultHelpToolsEnabled: false,
};

const MOCK_CONNECTION_PROFILE = {
  id: 'conn-1',
  provider: 'anthropic',
  apiKeyId: 'key-1',
  parameters: {},
  modelName: 'claude-3-haiku',
};

const MOCK_API_KEY = {
  id: 'key-1',
  key_value: 'sk-test-key',
};

const MOCK_CHAT = {
  id: 'chat-1',
  participants: [{ id: 'part-1', type: 'CHARACTER', characterId: 'char-1' }],
  imageProfileId: null,
  projectId: null,
  disabledTools: [],
  disabledToolGroups: [],
};

const BASE_OPTS = {
  userId: 'user-1',
  chatId: 'chat-1',
  characterName: 'Aria',
  question: 'What is the capital of France?',
  whisper: false,
  askerParticipantId: null,
};

/** Helper: build a minimal mock repos object. */
function makeMockRepos(overrides: Record<string, unknown> = {}) {
  return {
    characters: {
      findAll: jest.fn().mockResolvedValue([MOCK_CHARACTER]),
      // Asker resolution for either-side reachability (overlay-free raw read).
      // Defaults to "asker not found" → not Carina-enabled; tests that exercise
      // the enabled-asker line override this.
      findByIdRaw: jest.fn().mockResolvedValue(null),
    },
    connections: {
      findById: jest.fn().mockResolvedValue(MOCK_CONNECTION_PROFILE),
      findDefault: jest.fn().mockResolvedValue(MOCK_CONNECTION_PROFILE),
      findAll: jest.fn().mockResolvedValue([MOCK_CONNECTION_PROFILE]),
      findApiKeyById: jest.fn().mockResolvedValue(MOCK_API_KEY),
    },
    chats: {
      findById: jest.fn().mockResolvedValue(MOCK_CHAT),
      getMessages: jest.fn().mockResolvedValue([]),
      addMessage: jest.fn().mockResolvedValue(undefined),
    },
    imageProfiles: {
      findById: jest.fn().mockResolvedValue(null),
    },
    projectDocMountLinks: {
      findByProjectId: jest.fn().mockResolvedValue([]),
    },
    ...overrides,
  };
}

/** Default streamMessage async generator: yields a content chunk then done. */
async function* defaultStream() {
  yield { content: 'Paris.' };
  yield { done: true, rawResponse: { finishReason: 'stop' } };
}

// ── Setup ─────────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks();

  jest.mocked(getRepositories).mockReturnValue(makeMockRepos() as never);

  jest.mocked(buildIdentityStack).mockReturnValue('Identity stack text');

  jest.mocked(buildTools).mockResolvedValue({
    tools: [{ function: { name: 'web_search' } }],
    modelSupportsNativeTools: true,
    useNativeWebSearch: false,
  } as never);

  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'Paris.' };
    yield { done: true, rawResponse: { finishReason: 'stop' } };
  } as never);

  jest.mocked(detectToolCallsInResponse).mockReturnValue([]);
  jest.mocked(processToolCalls).mockResolvedValue({ toolMessages: [] } as never);
  jest.mocked(createToolContext).mockReturnValue({} as never);
  jest.mocked(supportsCapability).mockReturnValue(true);

  // By default no memories are recalled, so the system prompt is unchanged and
  // the existing assertions hold. Specific tests override these.
  jest.mocked(searchMemories).mockResolvedValue([]);
  jest.mocked(renderRelevant).mockReturnValue({
    content: '',
    tokenCount: 0,
    memoriesUsed: 0,
    lines: [],
    debugMemories: [],
  } as never);
  jest.mocked(enqueueCarinaMemoryExtraction).mockResolvedValue('job-mem-1' as never);
  jest.mocked(runBrahmaQuery).mockResolvedValue({ ok: true, answer: 'Brahma reply.' } as never);
  // postCarinaResponse returns the posted MessageEvent (the service reads
  // `.id` for messageId and splices the whole message into context upstream).
  jest.mocked(postCarinaResponse).mockResolvedValue({
    id: 'msg-123',
    type: 'message',
    role: 'ASSISTANT',
    content: 'Paris.',
    systemSender: 'carina',
    systemKind: 'carina-response',
    createdAt: '2026-06-07T00:00:00.000Z',
  } as never);
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('runCarinaQuery', () => {
  /** A provider that needs no key, as its plugin says. */
  const withKeylessOllama = () => {
    beforeEach(() => providerRegistry.initialize([
      { metadata: { providerName: 'OLLAMA', displayName: 'Ollama' }, config: { requiresApiKey: false, requiresBaseUrl: true }, text: {} },
    ] as never));
    afterEach(() => providerRegistry.initialize([]));
  };

  // ── 1. Happy path (public) ────────────────────────────────────────────────

  describe('happy path (public answer)', () => {
    it('returns ok:true with answer text and calls postCarinaResponse correctly', async () => {
      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({
        ok: true,
        answer: 'Paris.',
        messageId: 'msg-123',
        answererId: 'char-1',
        answererName: 'Aria',
      });

      expect(postCarinaResponse).toHaveBeenCalledTimes(1);
      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.whisper).toBe(false);
      expect(writerCall.answererId).toBe('char-1');
      expect(writerCall.question).toBe('What is the capital of France?');
      expect(writerCall.chatId).toBe('chat-1');

      // The posted message is returned so the orchestrator can splice it into
      // the same-turn context (the public same-cycle relay fix).
      expect(result.ok && result.message?.id).toBe('msg-123');
      expect(result.ok && result.message?.systemSender).toBe('carina');
    });

    it('resolves answerer case-insensitively (lower-case query)', async () => {
      const result = await runCarinaQuery({ ...BASE_OPTS, characterName: 'aria' });
      expect(result).toMatchObject({ ok: true, answererName: 'Aria' });
    });

    it('resolves answerer case-insensitively (mixed-case query)', async () => {
      const result = await runCarinaQuery({ ...BASE_OPTS, characterName: 'ARIA' });
      expect(result).toMatchObject({ ok: true, answererName: 'Aria' });
    });
  });

  // ── 2. Whisper path ───────────────────────────────────────────────────────

  describe('whisper path', () => {
    it('passes whisper:true and askerParticipantId to postCarinaResponse', async () => {
      const result = await runCarinaQuery({
        ...BASE_OPTS,
        whisper: true,
        askerParticipantId: 'p1',
      });

      expect(result).toMatchObject({ ok: true });
      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.whisper).toBe(true);
      expect(writerCall.askerParticipantId).toBe('p1');
    });

    it('passes whisper:true with null askerParticipantId when not provided', async () => {
      const result = await runCarinaQuery({
        ...BASE_OPTS,
        whisper: true,
        askerParticipantId: null,
      });

      expect(result).toMatchObject({ ok: true });
      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.whisper).toBe(true);
      expect(writerCall.askerParticipantId).toBeNull();
    });
  });

  // ── 2.5 onPosted live-surface callback ────────────────────────────────────

  describe('onPosted callback (live surfacing)', () => {
    it('invokes onPosted once with the posted message on success', async () => {
      const onPosted = jest.fn();
      const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });

      expect(result).toMatchObject({ ok: true });
      expect(onPosted).toHaveBeenCalledTimes(1);
      // It receives the exact message returned by postCarinaResponse.
      expect(onPosted.mock.calls[0][0]).toMatchObject({
        id: 'msg-123',
        systemSender: 'carina',
      });
    });

    it('fires onPosted for a whisper answer too', async () => {
      const onPosted = jest.fn();
      const result = await runCarinaQuery({
        ...BASE_OPTS,
        whisper: true,
        askerParticipantId: 'p1',
        onPosted,
      });

      expect(result).toMatchObject({ ok: true });
      expect(onPosted).toHaveBeenCalledTimes(1);
    });

    it('does NOT invoke onPosted when no answerer is found', async () => {
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: { findAll: jest.fn().mockResolvedValue([]) },
        }) as never,
      );
      const onPosted = jest.fn();

      const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(onPosted).not.toHaveBeenCalled();
    });

    it('does NOT invoke onPosted when the answer is empty', async () => {
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: '   ' };
        yield { done: true, rawResponse: { finishReason: 'stop' } };
      } as never);
      const onPosted = jest.fn();

      const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });

      expect(result).toMatchObject({ ok: false, error: { kind: 'llm-failed' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
      expect(onPosted).not.toHaveBeenCalled();
    });

    it('still returns ok:true when onPosted throws (emit failure never undoes the answer)', async () => {
      const onPosted = jest.fn(() => {
        throw new Error('stream closed');
      });

      const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });

      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
      expect(onPosted).toHaveBeenCalledTimes(1);
      // The memory-extraction enqueue still runs after a thrown emit.
      expect(enqueueCarinaMemoryExtraction).toHaveBeenCalledTimes(1);
    });
  });

  describe('the window of the answerer’s model', () => {
    withKeylessOllama();
    const profile = { ...MOCK_CONNECTION_PROFILE, provider: 'OLLAMA', apiKeyId: null, modelName: 'example-9b', baseUrl: 'http://127.0.0.1:59998', maxContext: 8192 };
    const answered = (n: number) => ({
      type: 'message', id: `carina-${n}`, role: 'ASSISTANT', systemSender: 'carina', systemKind: 'carina-response',
      content: `Answer ${n}. ${'word '.repeat(250)}`, carinaMeta: { answererId: 'char-1', question: `Question ${n}?` },
    });
    const ask = async (history: object[]) => {
      const repos = makeMockRepos();
      for (const read of [repos.connections.findById, repos.connections.findDefault]) read.mockResolvedValue(profile);
      repos.connections.findAll.mockResolvedValue([profile]);
      repos.chats.getMessages.mockResolvedValue(history);
      jest.mocked(getRepositories).mockReturnValue(repos as never);
      expect(await runCarinaQuery(BASE_OPTS)).toMatchObject({ ok: true });
      return jest.mocked(streamMessage).mock.calls[0][0];
    };

    it('is asked for as the profile states it', async () => {
      expect((await ask([])).modelParams).toMatchObject({ num_ctx: 8192 });
    });

    it('holds the newest earlier exchanges, and the oldest are left out', async () => {
      const { messages, connectionProfile } = await ask(Array.from({ length: 40 }, (_, i) => answered(i)));
      const sent = messages.map((m) => m.content);
      expect(sent[0]).toContain('Identity stack text');
      expect(sent.at(-1)).toContain(BASE_OPTS.question);
      expect(sent.at(-2)).toContain('Answer 39.');
      expect(sent[1]).toMatch(/^Question \d+\?$/);
      expect(sent).not.toContain('Question 0?');
      // The door would take it.
      expect(fitRequestToWindow({ messages, toolSchemaTokens: 0, profile: connectionProfile as never }).fit.verdict).toBe('fits');
    });

    it('takes a short history whole', async () => {
      expect((await ask([answered(0), answered(1)])).messages).toHaveLength(6);
    });
  });

  // ── 3. Not found ──────────────────────────────────────────────────────────

  describe('not found', () => {
    it('returns not-found when no character matches the name', async () => {
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: { findAll: jest.fn().mockResolvedValue([]) },
        }) as never,
      );

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found', characterName: 'Aria' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns not-found when character exists but canBeCarina is false', async () => {
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([
              { ...MOCK_CHARACTER, canBeCarina: false },
            ]),
          },
        }) as never,
      );

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns not-found when character exists but canBeCarina is null', async () => {
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([
              { ...MOCK_CHARACTER, canBeCarina: null },
            ]),
          },
        }) as never,
      );

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns not-found when name matches but is a different character', async () => {
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([
              { ...MOCK_CHARACTER, name: 'Beatrix' },
            ]),
          },
        }) as never,
      );

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });
  });

  // ── 3a. Either-side reachability (Carina on either side opens the line) ──────
  describe('either-side reachability', () => {
    const NON_ANSWERER = {
      ...MOCK_CHARACTER,
      id: 'char-plain',
      name: 'Plain',
      canBeCarina: false,
    };

    it('opens the line to a NON-answerer when the ASKER is Carina-enabled', async () => {
      // Asker participant 'p-asker' maps to an enabled character; the named
      // answerer ("Plain") is NOT itself an answerer. The line should still open.
      const findByIdRaw = jest
        .fn()
        .mockResolvedValue({ id: 'char-asker', canBeCarina: true });
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([NON_ANSWERER]),
            findByIdRaw,
          },
          chats: {
            findById: jest.fn().mockResolvedValue({
              ...MOCK_CHAT,
              participants: [
                { id: 'p-asker', type: 'CHARACTER', characterId: 'char-asker' },
                { id: 'part-plain', type: 'CHARACTER', characterId: 'char-plain' },
              ],
            }),
            getMessages: jest.fn().mockResolvedValue([]),
            addMessage: jest.fn().mockResolvedValue(undefined),
          },
        }) as never,
      );

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Plain',
        askerParticipantId: 'p-asker',
      });

      expect(result).toMatchObject({ ok: true, answererName: 'Plain' });
      expect(findByIdRaw).toHaveBeenCalledWith('char-asker');
      expect(postCarinaResponse).toHaveBeenCalledTimes(1);
    });

    it('stays not-found for a NON-answerer when the asker is NOT Carina-enabled', async () => {
      const findByIdRaw = jest
        .fn()
        .mockResolvedValue({ id: 'char-asker', canBeCarina: false });
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([NON_ANSWERER]),
            findByIdRaw,
          },
          chats: {
            findById: jest.fn().mockResolvedValue({
              ...MOCK_CHAT,
              participants: [
                { id: 'p-asker', type: 'CHARACTER', characterId: 'char-asker' },
              ],
            }),
            getMessages: jest.fn().mockResolvedValue([]),
            addMessage: jest.fn().mockResolvedValue(undefined),
          },
        }) as never,
      );

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Plain',
        askerParticipantId: 'p-asker',
      });

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('opens the line to a NON-answerer when the human operator initiated the query', async () => {
      // operatorInitiated short-circuits: the operator reaches anyone regardless
      // of persona flag, and we never touch findByIdRaw / the participant list.
      const findByIdRaw = jest.fn().mockResolvedValue(null);
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([NON_ANSWERER]),
            findByIdRaw,
          },
        }) as never,
      );

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Plain',
        askerParticipantId: null,
        operatorInitiated: true,
      });

      expect(result).toMatchObject({ ok: true, answererName: 'Plain' });
      expect(findByIdRaw).not.toHaveBeenCalled();
    });

    it('opens the line when the asking participant is the user-controlled persona', async () => {
      // No operatorInitiated flag, but the asker participant is controlledBy:'user'
      // — the operator's persona — so the line opens without reading canBeCarina.
      const findByIdRaw = jest.fn().mockResolvedValue(null);
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([NON_ANSWERER]),
            findByIdRaw,
          },
          chats: {
            findById: jest.fn().mockResolvedValue({
              ...MOCK_CHAT,
              participants: [
                { id: 'p-user', type: 'CHARACTER', characterId: 'char-user', controlledBy: 'user' },
              ],
            }),
            getMessages: jest.fn().mockResolvedValue([]),
            addMessage: jest.fn().mockResolvedValue(undefined),
          },
        }) as never,
      );

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Plain',
        askerParticipantId: 'p-user',
      });

      expect(result).toMatchObject({ ok: true, answererName: 'Plain' });
      expect(findByIdRaw).not.toHaveBeenCalled();
    });

    it('does NOT consult the asker when the named answerer is itself enabled', async () => {
      // Answerer "Aria" is canBeCarina — the answerer side already opens the
      // line, so the asker flag should never be read.
      const findByIdRaw = jest.fn().mockResolvedValue(null);
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([MOCK_CHARACTER]),
            findByIdRaw,
          },
        }) as never,
      );

      const result = await runCarinaQuery({ ...BASE_OPTS, askerParticipantId: 'p-asker' });

      expect(result).toMatchObject({ ok: true, answererName: 'Aria' });
      expect(findByIdRaw).not.toHaveBeenCalled();
    });
  });

  // ── 4. Connection-profile chain ───────────────────────────────────────────

  describe('connection profile resolution chain', () => {
    it('(a) uses defaultConnectionProfileId when present', async () => {
      const charWithDefault = { ...MOCK_CHARACTER, defaultConnectionProfileId: 'conn-1' };
      const repos = makeMockRepos({
        characters: { findAll: jest.fn().mockResolvedValue([charWithDefault]) },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      await runCarinaQuery(BASE_OPTS);

      expect(repos.connections.findById).toHaveBeenCalledWith('conn-1');
      // findDefault should NOT be called because findById succeeded
      expect(repos.connections.findDefault).not.toHaveBeenCalled();
    });

    it('(a) falls through to findDefault when defaultConnectionProfileId is missing', async () => {
      // MOCK_CHARACTER has no defaultConnectionProfileId
      const repos = makeMockRepos();
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      await runCarinaQuery(BASE_OPTS);

      expect(repos.connections.findById).not.toHaveBeenCalled();
      expect(repos.connections.findDefault).toHaveBeenCalledWith();
    });

    it('(a) falls through when defaultConnectionProfileId resolves to null', async () => {
      const charWithDefault = { ...MOCK_CHARACTER, defaultConnectionProfileId: 'conn-dead' };
      const repos = makeMockRepos({
        characters: { findAll: jest.fn().mockResolvedValue([charWithDefault]) },
        connections: {
          findById: jest.fn().mockResolvedValue(null),
          findDefault: jest.fn().mockResolvedValue(MOCK_CONNECTION_PROFILE),
          findAll: jest.fn().mockResolvedValue([]),
          findApiKeyById: jest.fn().mockResolvedValue(MOCK_API_KEY),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: true });
      expect(repos.connections.findDefault).toHaveBeenCalledWith();
    });

    it('(b) falls through to findAll when findDefault returns null', async () => {
      const webSearchProfile = { ...MOCK_CONNECTION_PROFILE, id: 'conn-web' };
      const repos = makeMockRepos({
        connections: {
          findById: jest.fn().mockResolvedValue(null),
          findDefault: jest.fn().mockResolvedValue(null),
          findAll: jest.fn().mockResolvedValue([webSearchProfile]),
          findApiKeyById: jest.fn().mockResolvedValue(MOCK_API_KEY),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);
      jest.mocked(supportsCapability).mockReturnValue(true);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: true });
      expect(repos.connections.findAll).toHaveBeenCalledWith();
      expect(supportsCapability).toHaveBeenCalledWith(webSearchProfile.provider, 'webSearch');
    });

    it('(c) returns no-profile when all fallbacks return null/empty', async () => {
      const repos = makeMockRepos({
        connections: {
          findById: jest.fn().mockResolvedValue(null),
          findDefault: jest.fn().mockResolvedValue(null),
          findAll: jest.fn().mockResolvedValue([]),
          findApiKeyById: jest.fn().mockResolvedValue(null),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'no-profile' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('(c) returns no-profile when findAll profiles exist but none support webSearch', async () => {
      const noWebSearchProfile = { ...MOCK_CONNECTION_PROFILE, id: 'conn-no-ws' };
      const repos = makeMockRepos({
        connections: {
          findById: jest.fn().mockResolvedValue(null),
          findDefault: jest.fn().mockResolvedValue(null),
          findAll: jest.fn().mockResolvedValue([noWebSearchProfile]),
          findApiKeyById: jest.fn().mockResolvedValue(null),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);
      jest.mocked(supportsCapability).mockReturnValue(false);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'no-profile' } });
    });
  });

  // ── 5. Tool access + ask_carina stripped ──────────────────────────────────

  describe('tool loop and ask_carina stripping', () => {
    it('strips ask_carina from tools passed to streamMessage', async () => {
      jest.mocked(buildTools).mockResolvedValue({
        tools: [
          { function: { name: 'ask_carina' } },
          { function: { name: 'web_search' } },
        ],
        modelSupportsNativeTools: true,
        useNativeWebSearch: false,
      } as never);

      // First call has a tool response; second call returns the final answer
      const FAKE_RAW = { finishReason: 'tool_calls' };
      jest.mocked(streamMessage)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: FAKE_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: 'Paris.' };
          yield { done: true, rawResponse: { finishReason: 'stop' } };
        } as never);

      jest.mocked(detectToolCallsInResponse)
        .mockReturnValueOnce([{ name: 'web_search', arguments: {}, callId: 'call-1' }])
        .mockReturnValueOnce([]);

      jest.mocked(processToolCalls).mockResolvedValue({
        toolMessages: [{ toolName: 'web_search', content: 'Paris is the capital.', callId: 'call-1' }],
      } as never);

      await runCarinaQuery(BASE_OPTS);

      // Both streamMessage calls should have been made
      expect(streamMessage).toHaveBeenCalledTimes(2);

      // Neither call should have tools containing ask_carina
      for (const call of jest.mocked(streamMessage).mock.calls) {
        const passedTools: Array<{ function?: { name?: string }; name?: string }> =
          (call[0] as { tools?: Array<{ function?: { name?: string }; name?: string }> }).tools ?? [];
        const hasAskCarina = passedTools.some(
          (t) => t.function?.name === 'ask_carina' || t.name === 'ask_carina',
        );
        expect(hasAskCarina).toBe(false);
      }
    });

    it('runs an ordinary answerer\'s tools under the asking turn\'s ceiling and offer', async () => {
      const offer = { kind: 'offered', names: new Set(['web_search']) };
      jest.mocked(buildTools).mockResolvedValue({
        tools: [{ function: { name: 'web_search' } }],
        modelSupportsNativeTools: true,
        useNativeWebSearch: false,
        customToolEffects: new Map(),
        pluginToolEffects: new Map(),
        offer,
      } as never);
      jest.mocked(streamMessage)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: { finishReason: 'tool_calls' } };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: 'Paris.' };
          yield { done: true, rawResponse: { finishReason: 'stop' } };
        } as never);
      jest.mocked(detectToolCallsInResponse)
        .mockReturnValueOnce([{ name: 'web_search', arguments: {}, callId: 'call-1' }])
        .mockReturnValueOnce([]);

      await runCarinaQuery({ ...BASE_OPTS, effectCeiling: 'read' });

      expect(buildTools).toHaveBeenCalledWith(expect.objectContaining({ effectCeiling: 'read' }));
      const toolContext = jest.mocked(processToolCalls).mock.calls[0][1];
      expect(toolContext).toMatchObject({ effectCeiling: 'read', toolOffer: offer });
    });

    it('hands the response\'s reasoning and thought signature back on the tool-call turn (#654)', async () => {
      jest.mocked(buildTools).mockResolvedValue({
        tools: [{ function: { name: 'web_search' } }],
        modelSupportsNativeTools: true,
        useNativeWebSearch: false,
      } as never);
      jest.mocked(streamMessage)
        .mockImplementationOnce(async function* () {
          // A thinking model streams its reasoning cumulatively, then the call.
          yield { content: '', reasoningContent: 'Look' };
          yield { content: '', reasoningContent: 'Look it up.', thoughtSignature: 'sig-xyz' };
          yield { done: true, rawResponse: { finishReason: 'tool_calls' } };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: 'Paris.' };
          yield { done: true, rawResponse: { finishReason: 'stop' } };
        } as never);
      jest.mocked(detectToolCallsInResponse)
        .mockReturnValueOnce([{ name: 'web_search', arguments: {}, callId: 'call-1' }])
        .mockReturnValueOnce([]);
      jest.mocked(processToolCalls).mockResolvedValue({
        toolMessages: [{ toolName: 'web_search', content: 'Paris is the capital.', callId: 'call-1' }],
      } as never);

      await runCarinaQuery(BASE_OPTS);

      expect(streamMessage).toHaveBeenCalledTimes(2);
      const second = jest.mocked(streamMessage).mock.calls[1][0] as { messages: Array<Record<string, unknown>> };
      const assistantTurn = second.messages.find((m) => m.role === 'assistant' && m.toolCalls);
      expect(assistantTurn).toBeDefined();
      expect(assistantTurn!.reasoningContent).toBe('Look it up.');
      expect(assistantTurn!.thoughtSignature).toBe('sig-xyz');
    });

    it('runs tool loop up to MAX_TOOL_ITERATIONS without infinite looping', async () => {
      const FAKE_RAW = { finishReason: 'tool_calls' };
      // Always return a tool call — the loop should cap at 5 iterations
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: 'partial' };
        yield { done: true, rawResponse: FAKE_RAW };
      } as never);

      jest.mocked(detectToolCallsInResponse).mockReturnValue([
        { name: 'web_search', arguments: {}, callId: 'call-x' },
      ]);
      jest.mocked(processToolCalls).mockResolvedValue({
        toolMessages: [{ toolName: 'web_search', content: 'result', callId: 'call-x' }],
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      // 1 initial call + 5 tool-loop calls = 6 total; result is empty → llm-failed
      // (because accumulated answer from 'partial' is non-empty after trim — actually
      // the loop replaces answer each iteration; last iteration also yields 'partial')
      // The service should return ok:true with answer 'partial' after hitting MAX_TOOL_ITERATIONS
      // because after MAX_TOOL_ITERATIONS iterations the while loop exits with rawResponse set
      // but detectToolCallsInResponse would have been called 5+1=6 times... let's just check
      // that streamMessage was called more than once (loop ran) and postCarinaResponse was called.
      expect(streamMessage).toHaveBeenCalledTimes(6); // 1 initial + 5 loop iterations
      // The answer from the last stream iteration is 'partial', which is non-empty
      expect(result).toMatchObject({ ok: true, answer: 'partial' });
    });
  });

  // ── 5.5 Forced-text final turn ────────────────────────────────────────────

  describe('forced-text final turn (tool-budget exhaustion)', () => {
    /** A tool call the model keeps emitting instead of answering. */
    const PENDING_TOOL_CALL = { name: 'web_search', arguments: {}, callId: 'call-x' };

    it('forces one tools-off turn and posts the prose answer when the tool budget is exhausted with an empty buffer', async () => {
      // The model thrashes tools with EMPTY content for the initial call + all 5
      // tool iterations (6 calls), never composing prose — the real Abigail case.
      const TOOLCALL_RAW = { finishReason: 'tool_calls' };
      jest.mocked(streamMessage)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        .mockImplementationOnce(async function* () {
          yield { content: '' };
          yield { done: true, rawResponse: TOOLCALL_RAW };
        } as never)
        // 7th call = the forced-text turn: it finally answers in prose.
        .mockImplementationOnce(async function* () {
          yield { content: 'We are 4.2 km out, and yes — I can track it.' };
          yield { done: true, rawResponse: { finishReason: 'stop' } };
        } as never);

      // Every response carries a pending tool call (incl. the last, which the
      // forced-text block inspects to decide whether to fire).
      jest.mocked(detectToolCallsInResponse).mockReturnValue([PENDING_TOOL_CALL]);
      jest.mocked(processToolCalls).mockResolvedValue({
        toolMessages: [{ toolName: 'web_search', content: 'result', callId: 'call-x' }],
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      // 1 initial + 5 tool-loop iterations + 1 forced-text turn = 7 streams.
      expect(streamMessage).toHaveBeenCalledTimes(7);
      // The forced turn is the only one offered NO tools (empty slate →
      // `undefined` downstream), so the model must answer in text.
      const forcedCall = jest.mocked(streamMessage).mock.calls[6][0] as { tools?: unknown[] };
      expect(forcedCall.tools).toEqual([]);
      // The earlier turns still carry the (ask_carina-stripped) tool slate.
      const loopCall = jest.mocked(streamMessage).mock.calls[5][0] as { tools?: unknown[] };
      expect((loopCall.tools ?? []).length).toBeGreaterThan(0);

      expect(result).toMatchObject({
        ok: true,
        answer: 'We are 4.2 km out, and yes — I can track it.',
      });
      expect(postCarinaResponse).toHaveBeenCalledTimes(1);
    });

    it('still returns llm-failed (gracefully) when even the forced-text turn yields nothing', async () => {
      // Persistent empty + tool_calls on EVERY stream, including the forced turn.
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: '' };
        yield { done: true, rawResponse: { finishReason: 'tool_calls' } };
      } as never);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([PENDING_TOOL_CALL]);
      jest.mocked(processToolCalls).mockResolvedValue({
        toolMessages: [{ toolName: 'web_search', content: 'result', callId: 'call-x' }],
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      // The forced-text turn is attempted exactly once (7th stream) and no more.
      expect(streamMessage).toHaveBeenCalledTimes(7);
      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'llm-failed', detail: 'empty response' },
      });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('does NOT fire a forced turn for a genuinely empty response with no pending tool calls', async () => {
      // A single stream that returns empty content AND no tool calls (finish:stop).
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: '' };
        yield { done: true, rawResponse: { finishReason: 'stop' } };
      } as never);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([]);

      const result = await runCarinaQuery(BASE_OPTS);

      // Just the one call — the forced turn must not run when there were no
      // pending tool calls to begin with.
      expect(streamMessage).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ ok: false, error: { kind: 'llm-failed', detail: 'empty response' } });
    });
  });

  // ── 5.6 A reply cut off at the output limit (#1083) ───────────────────────

  describe('a reply cut off at the output limit (#1083)', () => {
    const WHOLE = { id: 'call-whole', type: 'function', function: { name: 'web_search', arguments: '{"query":"Paris"}' } };
    const HALF = { id: 'call-half', type: 'function', function: { name: 'web_search', arguments: '{"query":"Par' } };
    const cutOff = (...toolCalls: unknown[]) => ({ choices: [{ finish_reason: 'length', message: { tool_calls: toolCalls } }] });

    /** One cut-off reply; the default stream answers "Paris." after it. */
    function firstReply(raw: unknown, calls: unknown[]): void {
      jest.mocked(streamMessage).mockImplementationOnce(async function* () {
        yield { done: true, rawResponse: raw };
      } as never);
      jest.mocked(detectToolCallsInResponse).mockReturnValueOnce(calls as never);
    }

    const secondRequestToolRows = () =>
      (jest.mocked(streamMessage).mock.calls[1][0] as { messages: Array<Record<string, unknown>> }).messages.filter(
        (m) => m.role === 'tool',
      );

    it('runs neither the whole call nor the half-written one, tells the model, and asks again', async () => {
      firstReply(cutOff(WHOLE, HALF), [{ name: 'web_search', arguments: { query: 'Paris' }, callId: 'call-whole' }]);
      const result = await runCarinaQuery(BASE_OPTS);
      expect(processToolCalls).not.toHaveBeenCalled();
      expect(streamMessage).toHaveBeenCalledTimes(2);
      const rows = secondRequestToolRows();
      expect(rows.map((m) => m.toolCallId)).toEqual(['call-whole', 'call-half']);
      for (const row of rows) expect(row.content).toContain('cut off');
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });

    it('asks again when the half-written call is the only one', async () => {
      firstReply(cutOff(HALF), []);
      const result = await runCarinaQuery(BASE_OPTS);
      expect(processToolCalls).not.toHaveBeenCalled();
      expect(secondRequestToolRows().map((m) => m.toolCallId)).toEqual(['call-half']);
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });

    it('sends no empty message after a call that Gemini garbled without a word (L412)', async () => {
      firstReply({ candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }, []);
      jest.mocked(processToolCalls).mockResolvedValueOnce({
        toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
        generatedImagePaths: [],
      } as never);
      const result = await runCarinaQuery(BASE_OPTS);
      const { messages } = jest.mocked(streamMessage).mock.calls[1][0];
      expect(messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('it was NOT executed') });
      expect(wordlessAssistantTurns(messages)).toEqual([]);
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });

    it('does not run an Anthropic call left with empty arguments', async () => {
      firstReply(
        { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 'toolu-1', name: 'web_search', input: {} }] },
        [{ name: 'web_search', arguments: {}, callId: 'toolu-1' }],
      );
      const result = await runCarinaQuery(BASE_OPTS);
      expect(processToolCalls).not.toHaveBeenCalled();
      expect(secondRequestToolRows()[0]).toMatchObject({
        toolCallId: 'toolu-1',
        content: expect.stringContaining('cut off'),
      });
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });

    it.each([
      ['posts the prose of the second', 'As far as I got.', { ok: true, answer: 'As far as I got.' }],
      ['forces no further answer when there is none', '', { ok: false }],
    ])('asks a provider that filters every reply with a call twice in all, and %s (L411)', async (_label, prose, expected) => {
      const filtered = { choices: [{ finish_reason: 'content_filter', message: { tool_calls: [WHOLE] } }] };
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: prose };
        yield { done: true, rawResponse: filtered };
      } as never);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([{ name: 'web_search', arguments: { query: 'Paris' }, callId: 'call-whole' }] as never);
      const result = await runCarinaQuery(BASE_OPTS);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([]);
      expect(processToolCalls).not.toHaveBeenCalled();
      expect(streamMessage).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject(expected);
    });

    it('forces no further answer when the second filtered reply comes with no round left (L411)', async () => {
      const ending = (finish_reason: string) => ({ choices: [{ finish_reason, message: { tool_calls: [WHOLE] } }] });
      const reasons = ['tool_calls', 'tool_calls', 'tool_calls', 'tool_calls', 'content_filter', 'content_filter', 'content_filter'];
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { done: true, rawResponse: ending(reasons.shift()!) };
      } as never);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([{ name: 'web_search', arguments: { query: 'Paris' }, callId: 'call-whole' }] as never);
      const result = await runCarinaQuery(BASE_OPTS);
      jest.mocked(detectToolCallsInResponse).mockReturnValue([]);
      expect(streamMessage).toHaveBeenCalledTimes(6);
      expect(result).toMatchObject({ ok: false });
    });

    it('forces the tools-off answer when every round was cut off mid-call', async () => {
      for (let i = 0; i < 6; i++) firstReply(cutOff(HALF), []);
      const result = await runCarinaQuery(BASE_OPTS);
      expect(processToolCalls).not.toHaveBeenCalled();
      // 1 initial + 5 rounds + the forced turn, which is offered no tools.
      expect(streamMessage).toHaveBeenCalledTimes(7);
      expect((jest.mocked(streamMessage).mock.calls[6][0] as { tools?: unknown[] }).tools).toEqual([]);
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });
  });

  // ── 6. Empty answer → llm-failed ─────────────────────────────────────────

  describe('empty answer', () => {
    it('returns llm-failed when streamMessage yields no content', async () => {
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { done: true, rawResponse: { finishReason: 'stop' } };
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'llm-failed', detail: 'empty response' },
      });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns llm-failed when streamMessage yields only whitespace content', async () => {
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: '   \n  ' };
        yield { done: true, rawResponse: { finishReason: 'stop' } };
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'llm-failed' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });
  });

  // ── 7. streamMessage throws → llm-failed ─────────────────────────────────

  describe('streamMessage throws', () => {
    it('returns llm-failed (never throws) when streamMessage throws', async () => {
      jest.mocked(streamMessage).mockImplementation(async function* () {
        throw new Error('Connection reset');
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'llm-failed' },
      });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns llm-failed (never throws) when streamMessage rejects during iteration', async () => {
      jest.mocked(streamMessage).mockImplementation(async function* () {
        yield { content: 'partial' };
        throw new Error('Stream interrupted');
      } as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'llm-failed' },
      });
    });
  });

  // ── 8. postCarinaResponse args (memory-suppression + systemSender note) ───

  describe('postCarinaResponse arguments (memory-suppression tag)', () => {
    /**
     * NOTE: The `systemSender:'carina'` tag that suppresses memory extraction
     * is set inside the REAL postCarinaResponse (writer.ts), not in this service.
     * Since the writer is mocked here, we cannot assert systemSender directly.
     * Instead we verify the args passed to the writer that determine routing:
     * answererId, question, participantId, chatId.
     *
     * A separate test of the real writer (writer.test.ts) would cover systemSender
     * and carinaMeta construction.
     */
    it('passes the correct answererId, question, participantId, and chatId to postCarinaResponse', async () => {
      await runCarinaQuery(BASE_OPTS);

      expect(postCarinaResponse).toHaveBeenCalledTimes(1);
      const args = jest.mocked(postCarinaResponse).mock.calls[0][0];

      expect(args.answererId).toBe('char-1');
      expect(args.question).toBe('What is the capital of France?');
      expect(args.participantId).toBe('part-1'); // answerer's participant id from chat
      expect(args.chatId).toBe('chat-1');
    });

    it('passes participantId as null when answerer is not a participant in the chat', async () => {
      const chatWithoutAnswerer = {
        ...MOCK_CHAT,
        participants: [{ id: 'part-99', type: 'CHARACTER', characterId: 'char-999' }],
      };
      const repos = makeMockRepos({
        chats: {
          findById: jest.fn().mockResolvedValue(chatWithoutAnswerer),
          getMessages: jest.fn().mockResolvedValue([]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      await runCarinaQuery(BASE_OPTS);

      const args = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(args.participantId).toBeNull();
    });
  });

  // ── Additional edge cases ─────────────────────────────────────────────────

  describe('edge cases', () => {
    withKeylessOllama();

    it('returns llm-failed when chat is not found', async () => {
      const repos = makeMockRepos({
        chats: {
          findById: jest.fn().mockResolvedValue(null),
          getMessages: jest.fn().mockResolvedValue([]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: false, error: { kind: 'llm-failed', detail: 'chat not found' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('returns llm-failed when postCarinaResponse returns null (persist failure)', async () => {
      jest.mocked(postCarinaResponse).mockResolvedValue(null);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'llm-failed', detail: 'failed to persist answer' },
      });
    });

    it('picks first canBeCarina:true character by createdAt when multiple match', async () => {
      const older = { ...MOCK_CHARACTER, id: 'char-old', createdAt: '2023-01-01T00:00:00.000Z' };
      const newer = { ...MOCK_CHARACTER, id: 'char-new', createdAt: '2024-01-01T00:00:00.000Z' };
      const repos = makeMockRepos({
        characters: { findAll: jest.fn().mockResolvedValue([newer, older]) },
        chats: {
          findById: jest.fn().mockResolvedValue({
            ...MOCK_CHAT,
            participants: [
              { id: 'part-old', type: 'CHARACTER', characterId: 'char-old' },
              { id: 'part-new', type: 'CHARACTER', characterId: 'char-new' },
            ],
          }),
          getMessages: jest.fn().mockResolvedValue([]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: true, answererId: 'char-old' });
    });

    it('does not call findApiKeyById when connection profile has no apiKeyId', async () => {
      const profileNoKey = { ...MOCK_CONNECTION_PROFILE, provider: 'OLLAMA', apiKeyId: null };
      const repos = makeMockRepos({
        connections: {
          findById: jest.fn().mockResolvedValue(null),
          findDefault: jest.fn().mockResolvedValue(profileNoKey),
          findAll: jest.fn().mockResolvedValue([]),
          findApiKeyById: jest.fn().mockResolvedValue(null),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      const result = await runCarinaQuery(BASE_OPTS);

      expect(result).toMatchObject({ ok: true });
      expect(repos.connections.findApiKeyById).not.toHaveBeenCalled();
    });

    it('loads prior carina exchanges from chat messages for continuity', async () => {
      const priorCarinaMsg = {
        id: 'prev-msg',
        type: 'message',
        systemSender: 'carina',
        systemKind: 'carina-response',
        content: 'Lyon is the second city.',
        carinaMeta: { answererId: 'char-1', question: 'What is the second city?' },
      };
      const repos = makeMockRepos({
        chats: {
          findById: jest.fn().mockResolvedValue(MOCK_CHAT),
          getMessages: jest.fn().mockResolvedValue([priorCarinaMsg]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      await runCarinaQuery(BASE_OPTS);

      // The prior exchange should appear in the messages array passed to streamMessage
      const messagesArg: Array<{ role: string; content: string }> =
        (jest.mocked(streamMessage).mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
      const userExchange = messagesArg.find((m) => m.content === 'What is the second city?');
      const assistantExchange = messagesArg.find((m) => m.content === 'Lyon is the second city.');
      expect(userExchange).toBeDefined();
      expect(assistantExchange).toBeDefined();
    });

    it('ignores carina messages for OTHER answerers when loading prior exchanges', async () => {
      const priorForOtherChar = {
        id: 'prev-msg',
        type: 'message',
        systemSender: 'carina',
        systemKind: 'carina-response',
        content: 'Other answer.',
        carinaMeta: { answererId: 'char-OTHER', question: 'Some question?' },
      };
      const repos = makeMockRepos({
        chats: {
          findById: jest.fn().mockResolvedValue(MOCK_CHAT),
          getMessages: jest.fn().mockResolvedValue([priorForOtherChar]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
      });
      jest.mocked(getRepositories).mockReturnValue(repos as never);

      await runCarinaQuery(BASE_OPTS);

      const messagesArg: Array<{ role: string; content: string }> =
        (jest.mocked(streamMessage).mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
      const otherExchange = messagesArg.find((m) => m.content === 'Other answer.');
      expect(otherExchange).toBeUndefined();
    });

    it('includes the Reference Query instruction in the system prompt', async () => {
      await runCarinaQuery(BASE_OPTS);

      const messagesArg: Array<{ role: string; content: string }> =
        (jest.mocked(streamMessage).mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
      const sysMessage = messagesArg.find((m) => m.role === 'system');
      expect(sysMessage?.content).toContain('Reference Query');
    });
  });

  // ── Memory recall into the call (Commonplace Book whisper) ────────────────
  describe('memory recall', () => {
    function withRecalledMemories() {
      jest.mocked(searchMemories).mockResolvedValue([
        { memory: { id: 'm1' }, score: 0.9, usedEmbedding: true },
      ] as never);
      jest.mocked(renderRelevant).mockReturnValue({
        content: '## Relevant Memories\n- [today] Aria prefers terse answers.',
        tokenCount: 20,
        memoriesUsed: 1,
        lines: [{ memoryId: 'm1', line: '- [today] Aria prefers terse answers.', body: 'Aria prefers terse answers.' }],
        debugMemories: [],
      } as never);
    }

    it('recalls the answerer\'s memories against the question (default embedding profile)', async () => {
      withRecalledMemories();
      await runCarinaQuery(BASE_OPTS);

      expect(searchMemories).toHaveBeenCalledTimes(1);
      const [characterId, query, opts] = jest.mocked(searchMemories).mock.calls[0];
      expect(characterId).toBe('char-1');
      expect(query).toBe('What is the capital of France?');
      expect(opts).toMatchObject({ userId: 'user-1', embeddingProfileId: undefined });
    });

    it('injects the recalled memories into the system prompt', async () => {
      withRecalledMemories();
      await runCarinaQuery(BASE_OPTS);

      const messagesArg: Array<{ role: string; content: string }> =
        (jest.mocked(streamMessage).mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
      const sysMessage = messagesArg.find((m) => m.role === 'system');
      expect(sysMessage?.content).toContain('You remember the following entries');
      expect(sysMessage?.content).toContain('Aria prefers terse answers.');
    });

    it('omits the recall section when nothing relevant is found', async () => {
      // Defaults already return [] / empty content.
      await runCarinaQuery(BASE_OPTS);

      const messagesArg: Array<{ role: string; content: string }> =
        (jest.mocked(streamMessage).mock.calls[0][0] as { messages: Array<{ role: string; content: string }> }).messages;
      const sysMessage = messagesArg.find((m) => m.role === 'system');
      expect(sysMessage?.content).not.toContain('You remember the following entries');
    });

    it('answers anyway when memory recall throws', async () => {
      jest.mocked(searchMemories).mockRejectedValue(new Error('vector store down'));
      const result = await runCarinaQuery(BASE_OPTS);
      expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    });
  });

  // ── Memory formation (CARINA_MEMORY_EXTRACTION enqueue) ───────────────────
  describe('memory formation', () => {
    it('enqueues a Carina memory-extraction job after a successful public answer', async () => {
      await runCarinaQuery(BASE_OPTS);

      expect(enqueueCarinaMemoryExtraction).toHaveBeenCalledTimes(1);
      const [payload] = jest.mocked(enqueueCarinaMemoryExtraction).mock.calls[0];
      expect(payload).toEqual({
        chatId: 'chat-1',
        carinaMessageId: 'msg-123',
        answererId: 'char-1',
        connectionProfileId: 'conn-1',
      });
    });

    it('enqueues extraction for whispered answers too', async () => {
      await runCarinaQuery({ ...BASE_OPTS, whisper: true, askerParticipantId: 'p1' });
      expect(enqueueCarinaMemoryExtraction).toHaveBeenCalledTimes(1);
    });

    it('does not enqueue extraction when the answer fails to persist', async () => {
      jest.mocked(postCarinaResponse).mockResolvedValue(null as never);
      await runCarinaQuery(BASE_OPTS);
      expect(enqueueCarinaMemoryExtraction).not.toHaveBeenCalled();
    });

    it('still returns the answer when the extraction enqueue throws', async () => {
      jest.mocked(enqueueCarinaMemoryExtraction).mockRejectedValue(new Error('queue down'));
      const result = await runCarinaQuery(BASE_OPTS);
      expect(result).toMatchObject({ ok: true, answer: 'Paris.', messageId: 'msg-123' });
    });
  });

  // ── Brahma Console pseudocharacter ────────────────────────────────────────

  describe('Brahma Console as a Carina answerer', () => {
    /** Repos whose only character is "Aria" — so the name "Brahma" never matches
     *  a real character and the pseudocharacter branch is eligible. The asker
     *  participant `part-2` resolves to an LLM character whose transparency the
     *  test controls via `findByIdRaw`. */
    function makeBrahmaRepos(transparency: boolean | null) {
      return makeMockRepos({
        chats: {
          findById: jest.fn().mockResolvedValue({
            ...MOCK_CHAT,
            participants: [{ id: 'part-2', type: 'CHARACTER', characterId: 'char-2', controlledBy: 'llm' }],
          }),
          getMessages: jest.fn().mockResolvedValue([]),
          addMessage: jest.fn().mockResolvedValue(undefined),
        },
        characters: {
          findAll: jest.fn().mockResolvedValue([MOCK_CHARACTER]),
          findByIdRaw: jest.fn().mockResolvedValue({ id: 'char-2', systemTransparency: transparency }),
        },
      });
    }

    it('operator @Brahma: runs the one-shot engine, posts with the Brahma sentinel, and forms no memories', async () => {
      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        operatorInitiated: true,
      });

      expect(runBrahmaQuery).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ ok: true, answer: 'Brahma reply.', answererName: 'Brahma' });

      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.answererId).toBe(BRAHMA_CARINA_ANSWERER_ID);
      expect(writerCall.participantId).toBeNull();

      // Brahma is memory-free: no recall, no extraction job, no identity stack.
      expect(enqueueCarinaMemoryExtraction).not.toHaveBeenCalled();
      expect(searchMemories).not.toHaveBeenCalled();
      expect(buildIdentityStack).not.toHaveBeenCalled();
    });

    it('whispered @Brahma? targets the asker and carries the sentinel', async () => {
      await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        whisper: true,
        operatorInitiated: true,
        askerParticipantId: 'p-user',
      });
      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.whisper).toBe(true);
      expect(writerCall.askerParticipantId).toBe('p-user');
      expect(writerCall.answererId).toBe(BRAHMA_CARINA_ANSWERER_ID);
    });

    it('a transparent LLM character may reach Brahma via ask_carina', async () => {
      jest.mocked(getRepositories).mockReturnValue(makeBrahmaRepos(true) as never);

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        askerParticipantId: 'part-2',
      });

      expect(runBrahmaQuery).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ ok: true, answererName: 'Brahma' });
    });

    it.each(['read', 'none'] as const)('refuses Brahma outright from a turn capped at %s', async (ceiling) => {
      jest.mocked(getRepositories).mockReturnValue(makeBrahmaRepos(true) as never);

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        askerParticipantId: 'part-2',
        effectCeiling: ceiling,
      });

      expect(result).toMatchObject({ ok: false, error: { kind: 'refused', characterName: 'Brahma' } });
      expect(runBrahmaQuery).not.toHaveBeenCalled();
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });

    it('passes a write ceiling down to the Brahma engine', async () => {
      jest.mocked(getRepositories).mockReturnValue(makeBrahmaRepos(true) as never);

      await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        askerParticipantId: 'part-2',
        effectCeiling: 'write',
      });

      expect(runBrahmaQuery).toHaveBeenCalledWith(expect.objectContaining({ effectCeiling: 'write' }));
    });

    it('an opaque LLM character cannot reach Brahma — not-found, Console stays invisible', async () => {
      jest.mocked(getRepositories).mockReturnValue(makeBrahmaRepos(null) as never);

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        askerParticipantId: 'part-2',
      });

      expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
      expect(runBrahmaQuery).not.toHaveBeenCalled();
    });

    it('a real character named "Brahma" wins over the Console pseudocharacter', async () => {
      const realBrahma = { ...MOCK_CHARACTER, id: 'char-real-brahma', name: 'Brahma', canBeCarina: true };
      jest.mocked(getRepositories).mockReturnValue(
        makeMockRepos({
          characters: {
            findAll: jest.fn().mockResolvedValue([realBrahma]),
            findByIdRaw: jest.fn().mockResolvedValue(null),
          },
        }) as never,
      );

      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        operatorInitiated: true,
      });

      expect(runBrahmaQuery).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: true, answererId: 'char-real-brahma', answererName: 'Brahma' });
      const writerCall = jest.mocked(postCarinaResponse).mock.calls[0][0];
      expect(writerCall.answererId).toBe('char-real-brahma');
    });

    it('posts nothing for a stopped Brahma query, and names it as stopped (L239)', async () => {
      jest.mocked(runBrahmaQuery).mockResolvedValue({ ok: false, stopped: true });
      const onPosted = jest.fn();
      const result = await runCarinaQuery({ ...BASE_OPTS, characterName: 'Brahma', operatorInitiated: true, onPosted });
      expect(result).toEqual({ ok: false, error: { kind: 'stopped', characterName: 'Brahma' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
      expect(onPosted).not.toHaveBeenCalled();
    });

    it('maps a no-profile failure from the Brahma engine to a no-profile Carina error', async () => {
      jest.mocked(runBrahmaQuery).mockResolvedValue({ ok: false, detail: 'no-profile' } as never);
      const result = await runCarinaQuery({
        ...BASE_OPTS,
        characterName: 'Brahma',
        operatorInitiated: true,
      });
      expect(result).toMatchObject({ ok: false, error: { kind: 'no-profile', characterName: 'Brahma' } });
      expect(postCarinaResponse).not.toHaveBeenCalled();
    });
  });
});

// ── The agent run: the answerer's work is shown while it happens ─────────────

describe('runCarinaQuery — the agent run', () => {
  afterEach(() => __resetAgentRunsForTests());

  it('shows a run named for the answerer while it works, and none once it has answered', async () => {
    let during: ReturnType<typeof listAgentRuns> = [];
    jest.mocked(streamMessage).mockImplementationOnce(async function* () {
      during = listAgentRuns('chat-1');
      yield { content: 'Paris.' };
      yield { done: true, rawResponse: { finishReason: 'stop' } };
    } as never);

    const result = await runCarinaQuery(BASE_OPTS);

    expect(result.ok).toBe(true);
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ scope: 'chat-1', kind: 'carina', actor: 'Aria', subject: null });
    expect(listAgentRuns('chat-1')).toEqual([]);
  });

  it('logs the tool calls the answerer makes, through the encoder it hands the executor', async () => {
    let afterTools: ReturnType<typeof listAgentRuns> = [];
    jest.mocked(streamMessage)
      .mockImplementationOnce(async function* () {
        yield { content: '' };
        yield { done: true, rawResponse: { finishReason: 'tool_calls' } };
      } as never)
      .mockImplementationOnce(async function* () {
        afterTools = listAgentRuns('chat-1');
        yield { content: 'Paris.' };
        yield { done: true, rawResponse: { finishReason: 'stop' } };
      } as never);
    jest.mocked(detectToolCallsInResponse)
      .mockReturnValueOnce([{ name: 'web_search', arguments: { query: 'capital of France' }, callId: 'call-1' }])
      .mockReturnValueOnce([]);
    // The real executor writes these two frames with the encoder it is given.
    jest.mocked(processToolCalls).mockImplementationOnce(async (calls, _context, controller, encoder) => {
      controller.enqueue(encodeFrame(encoder, {
        kind: 'toolsDetected',
        names: calls.map((c) => c.name),
        arguments: calls.map((c) => c.arguments),
      }));
      controller.enqueue(encodeFrame(encoder, { kind: 'toolResult', index: 0, name: 'web_search', success: true }));
      return { toolMessages: [{ toolName: 'web_search', content: 'Paris.', callId: 'call-1' }] } as never;
    });

    await runCarinaQuery(BASE_OPTS);

    expect(afterTools[0].toolCalls).toEqual([
      { name: 'web_search', arguments: { query: 'capital of France' }, pending: false, success: true },
    ]);
  });

  it('logs the answerer\'s reasoning as it arrives, and never returns it as the answer', async () => {
    let during: ReturnType<typeof listAgentRuns> = [];
    jest.mocked(streamMessage).mockImplementationOnce(async function* () {
      yield { reasoningContent: 'France. Its capital' };
      yield { reasoningContent: 'France. Its capital is Paris.' };
      during = listAgentRuns('chat-1');
      yield { content: 'Paris.' };
      yield { done: true, rawResponse: { finishReason: 'stop' } };
    } as never);

    const result = await runCarinaQuery(BASE_OPTS);

    expect(during[0].reasoning).toBe('France. Its capital is Paris.');
    expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
  });

  it('ends the run when the model call throws', async () => {
    jest.mocked(streamMessage).mockImplementationOnce(async function* () {
      throw new Error('provider fell over');
    } as never);

    const result = await runCarinaQuery(BASE_OPTS);

    expect(result.ok).toBe(false);
    expect(listAgentRuns('chat-1')).toEqual([]);
  });

  it('opens no run when there is nobody to answer', async () => {
    const result = await runCarinaQuery({ ...BASE_OPTS, characterName: 'Nobody By That Name' });
    expect(result).toMatchObject({ ok: false });
    expect(listAgentRuns('chat-1')).toEqual([]);
  });
});

// ── An answer whose provider never said why it stopped (#1107) ────────────────

describe('runCarinaQuery — an answer with no finish reason (#1107)', () => {
  function answering(provider: string, finish_reason: string | null) {
    const repos = makeMockRepos();
    repos.connections.findDefault.mockResolvedValue({ ...MOCK_CONNECTION_PROFILE, provider });
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'Paris, which' };
      yield { done: true, rawResponse: { choices: [{ finish_reason }] } };
    } as never);
  }

  it.each(['OPENROUTER', 'LLAMA_CPP'])('posts a %s answer and says it may be missing its ending', async (provider) => {
    answering(provider, null);
    const onPosted = jest.fn();
    const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });
    expect(result).toMatchObject({ ok: true, answer: 'Paris, which', endedWithoutReason: true });
    expect(postCarinaResponse).toHaveBeenCalledTimes(1);
    expect(onPosted).toHaveBeenCalledWith(expect.objectContaining({ id: 'msg-123' }), true);
  });

  it.each([['OPENROUTER', 'stop'], ['OPENAI_COMPATIBLE', null]])('says nothing of a %s answer that ended with %s', async (provider, reason) => {
    answering(provider, reason);
    const onPosted = jest.fn();
    const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });
    expect(result).not.toHaveProperty('endedWithoutReason');
    expect(onPosted).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('says nothing of an answer the operator stopped', async () => {
    answering('OPENROUTER', null);
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'Paris, which' };
      void stopActiveTurns('chat-1');
      yield { done: true, rawResponse: { choices: [{ finish_reason: null }] } };
    } as never);
    const onPosted = jest.fn();
    await runWithTurnControl('chat-1', () => runCarinaQuery({ ...BASE_OPTS, onPosted }));
    expect(onPosted).toHaveBeenCalledWith(expect.anything(), false);
  });

  it('passes on what the Brahma engine said of its own answer', async () => {
    jest.mocked(runBrahmaQuery).mockResolvedValue({ ok: true, answer: 'Twelve ta', endedWithoutReason: true });
    const onPosted = jest.fn();
    const result = await runCarinaQuery({ ...BASE_OPTS, characterName: 'Brahma', operatorInitiated: true, onPosted });
    expect(result).toMatchObject({ ok: true, answererName: 'Brahma', endedWithoutReason: true });
    expect(onPosted).toHaveBeenCalledWith(expect.anything(), true);
  });
});

// ── Answer guards: length cap and coherence ──────────────────────────────────

describe('runCarinaQuery answer guards', () => {
  it('caps the answerer profile\'s Max Tokens for the Carina call and keeps its other knobs', async () => {
    const repos = makeMockRepos();
    repos.connections.findDefault.mockResolvedValue({
      ...MOCK_CONNECTION_PROFILE,
      parameters: { max_tokens: 384000, temperature: 1.1, top_p: 0.9 },
    });
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const result = await runCarinaQuery(BASE_OPTS);

    expect(result).toMatchObject({ ok: true, answer: 'Paris.' });
    const call = jest.mocked(streamMessage).mock.calls[0][0] as { modelParams: Record<string, unknown> };
    expect(call.modelParams).toEqual({ max_tokens: 8192, temperature: 1.1, top_p: 0.9 });
  });

  it('does not post a reply that dissolves into script salad, and reports it as llm-failed', async () => {
    const salad =
      'The gardener said the roses would keep until Thursday. ' +
      'Then: brokeнcrate wilowд ferμnт tonθκ rainsю hollowж bridgeש pondك marble丘ϟ quietЖtoast. '.repeat(3);
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: salad };
      yield { done: true, rawResponse: { finishReason: 'stop' } };
    } as never);
    const onPosted = jest.fn();

    const result = await runCarinaQuery({ ...BASE_OPTS, onPosted });

    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'llm-failed', detail: expect.stringContaining('gibberish') },
    });
    expect(postCarinaResponse).not.toHaveBeenCalled();
    expect(onPosted).not.toHaveBeenCalled();
    expect(enqueueCarinaMemoryExtraction).not.toHaveBeenCalled();
  });
});
