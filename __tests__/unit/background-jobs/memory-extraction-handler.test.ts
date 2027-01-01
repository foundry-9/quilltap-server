/**
 * Tests for the MEMORY_EXTRACTION job handler.
 *
 * The handler is one unit of work for `lib/memory/extraction/`: it looks up
 * the payload's connection profile, builds the extraction context once, and
 * runs the pass the payload names (`runTurnExtraction` for a turn,
 * `runFoldCatchup` for a fold catch-up). What it does with the result — debug
 * lines onto the turn's message, a cost event, a retryable failure when a pass
 * was lost to a timeout, a follow-up catch-up job — is asserted here; the
 * passes themselves are tested beside `lib/memory/extraction/`.
 */

import { handleMemoryExtraction } from '@/lib/background-jobs/handlers/memory-extraction';
import { getRepositories } from '@/lib/repositories/factory';
import {
  buildExtractionContext,
  ExtractionContextError,
  runFoldCatchup,
  runTurnExtraction,
} from '@/lib/memory/extraction';
import { CheapLLMTaskLostError } from '@/lib/memory/cheap-llm-tasks';
import { createMemoryExtractionEvent } from '@/lib/services/system-events.service';
import { estimateMessageCost } from '@/lib/services/cost-estimation.service';
import { enqueueMemoryExtraction, joinedTurnOf, recordTurnReadThrough, turnExtractionWaitUntil, turnReadThrough } from '@/lib/background-jobs/queue-service';
import { rereadStart, retireTurnMemoriesBeforeReread } from '@/lib/services/chat-message/message-edit-impact';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

jest.mock('@/lib/logger', () => {
  const childLogger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  return {
    logger: {
      ...childLogger,
      child: jest.fn(() => childLogger),
    },
  };
});

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/memory/extraction', () => {
  const actual = jest.requireActual('@/lib/memory/extraction/context');
  return {
    ExtractionContextError: actual.ExtractionContextError,
    buildExtractionContext: jest.fn(),
    runTurnExtraction: jest.fn(),
    runFoldCatchup: jest.fn(),
    lostWork: jest.requireActual('@/lib/memory/extraction/run').lostWork,
    withoutLoss: jest.requireActual('@/lib/memory/extraction/run').withoutLoss,
  };
});

jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  CheapLLMTaskLostError: class CheapLLMTaskLostError extends Error {
    constructor(public readonly taskType: string, detail: string) {
      super(`${taskType}: ${detail}`);
      this.name = 'CheapLLMTaskLostError';
    }
  },
}));

jest.mock('@/lib/services/system-events.service', () => ({
  createMemoryExtractionEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn().mockResolvedValue({ cost: 0.01, source: 'estimate' }),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  ...jest.requireActual('@/lib/background-jobs/queue-service'),
  enqueueMemoryExtraction: jest.fn().mockResolvedValue('job-next'),
  turnExtractionWaitUntil: jest.fn().mockResolvedValue(null),
  turnReadThrough: jest.fn().mockResolvedValue('line-1'),
  recordTurnPutOff: jest.fn().mockResolvedValue(undefined),
  joinedTurnOf: jest.fn().mockResolvedValue(null),
  recordTurnReadThrough: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/services/chat-message/message-edit-impact', () => ({
  retireTurnMemoriesBeforeReread: jest.fn().mockResolvedValue(0),
  rereadStart: jest.fn(async (payload: { extractAfterMessageId?: string | null }) => payload.extractAfterMessageId ?? null),
}));

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;
const mockBuildContext = buildExtractionContext as jest.Mock;
const mockRunTurn = runTurnExtraction as jest.Mock;
const mockRunFoldCatchup = runFoldCatchup as jest.Mock;

const PROFILE = { id: 'profile-1', provider: 'OPENAI', modelName: 'gpt-test' };

type MockRepositories = {
  connections: { findById: jest.Mock };
  chats: { updateMessage: jest.Mock };
};

let repositories: MockRepositories;

const ctx = {
  chat: { id: 'chat-1' },
  route: { connectionProfile: PROFILE },
  project: { id: null, description: null },
  // The finalizer's recall record is already on the message; an earlier
  // extraction's line is replaced.
  messages: async () => [
    { id: 'assistant-msg-1', debugMemoryLogs: ['[Recall] deliver: head 2', '[Recall:ring] mem-a mem-b', '[Memory] an earlier run'] },
  ],
};

function passResult(overrides: Record<string, unknown> = {}) {
  return {
    pass: 'self-turn',
    calls: 1,
    timedOut: 0,
    failed: 0,
    admitted: [],
    createdIds: [],
    reinforcedIds: [],
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    debugLogs: [],
    sourceMessageId: 'assistant-msg-1',
    hadContributions: true,
    readMessageIds: ['user-msg-1', 'assistant-msg-1'],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();

  repositories = {
    connections: { findById: jest.fn().mockResolvedValue(PROFILE) },
    chats: { updateMessage: jest.fn().mockResolvedValue(undefined) },
  };

  mockGetRepositories.mockReturnValue(repositories as any);
  mockBuildContext.mockResolvedValue(ctx);
  mockRunTurn.mockResolvedValue(passResult());
});

describe('handleMemoryExtraction (per-turn)', () => {
  const buildJob = (overrides: Record<string, unknown> = {}) => ({
    id: 'job-1',
    payload: {
      chatId: 'chat-1',
      turnOpenerMessageId: 'user-msg-1',
      connectionProfileId: 'profile-1',
      ...overrides,
    },
  });

  it('builds one extraction context on the payload profile and runs the turn it locates', async () => {
    await handleMemoryExtraction(buildJob({ extractionAnchorMessageId: 'assistant-msg-1' }) as any);

    expect(repositories.connections.findById).toHaveBeenCalledWith('profile-1');
    expect(mockBuildContext).toHaveBeenCalledTimes(1);
    expect(mockBuildContext).toHaveBeenCalledWith('chat-1', SINGLE_USER_ID, { connectionProfile: PROFILE, summaryReaders: expect.any(Function), backfill: false });
    expect(mockRunTurn).toHaveBeenCalledTimes(1);
    expect(mockRunTurn).toHaveBeenCalledWith(ctx, {
      turnOpenerMessageId: 'user-msg-1',
      extractionAnchorMessageId: 'assistant-msg-1',
      extractAfterMessageId: null,
      earlierReadThrough: expect.any(Function),
    });
    expect(mockRunFoldCatchup).not.toHaveBeenCalled();
  });

  it('gives way to another job of the turn: queues itself for later and reads nothing (#956)', async () => {
    const scheduledAt = new Date(Date.now() + 15_000);
    jest.mocked(turnExtractionWaitUntil).mockResolvedValueOnce(scheduledAt);
    const job = { ...buildJob(), priority: 200 };

    await handleMemoryExtraction(job as any);

    expect(turnExtractionWaitUntil).toHaveBeenCalledWith(job);
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(job.payload, { scheduledAt, lane: 'conversation', keepWaitingPayload: true });
    expect(mockBuildContext).not.toHaveBeenCalled();
    expect(mockRunTurn).not.toHaveBeenCalled();
  });

  describe('for a rewritten line (#1009)', () => {
    const reread = { backfill: true, reread: { messageIds: ['line-1'], reason: 'message-edit' } };
    const rereadJob = (attempts: number) => ({ ...buildJob(reread), priority: 100, attempts, maxAttempts: 3 });

    it('reads the turn whole at once when no other job wrote for it', async () => {
      const job = rereadJob(1);
      await handleMemoryExtraction(job as any);
      expect(retireTurnMemoriesBeforeReread).toHaveBeenCalledWith(job.payload);
      expect(mockBuildContext).toHaveBeenCalledWith('chat-1', SINGLE_USER_ID, { connectionProfile: PROFILE, summaryReaders: expect.any(Function), backfill: true });
      expect(mockRunTurn).toHaveBeenCalledTimes(1);
      expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
    });

    // A retry retires its own first attempt's memories: the follow-up gets what attempts are left, never a fresh count.
    it.each([[1, 3], [2, 2], [3, 1]])('leaves the reading to a follow-up when it retired something (attempt %i)', async (attempts, maxAttempts) => {
      jest.mocked(retireTurnMemoriesBeforeReread).mockResolvedValueOnce(2);
      const job = rereadJob(attempts);
      await handleMemoryExtraction(job as any);
      expect(enqueueMemoryExtraction).toHaveBeenCalledTimes(1);
      expect(enqueueMemoryExtraction).toHaveBeenCalledWith(job.payload, { lane: 'backfill', maxAttempts, skipDedupCheck: true });
      expect(mockRunTurn).not.toHaveBeenCalled();
      expect(recordTurnReadThrough).not.toHaveBeenCalled();
    });

    // A waiting live job must not be given the payload: in the job child that write can miss unseen.
    it('retires nothing while another job of the turn is ahead, and waits as a job of its own', async () => {
      const scheduledAt = new Date();
      jest.mocked(turnExtractionWaitUntil).mockResolvedValueOnce(scheduledAt);
      const job = rereadJob(1);
      await handleMemoryExtraction(job as any);
      expect(retireTurnMemoriesBeforeReread).not.toHaveBeenCalled();
      expect(enqueueMemoryExtraction).toHaveBeenCalledWith(job.payload, { scheduledAt, lane: 'backfill', keepWaitingPayload: true, skipDedupCheck: true });
    });

    it('is not asked of an ordinary turn', async () => {
      await handleMemoryExtraction(buildJob() as any);
      expect(retireTurnMemoriesBeforeReread).not.toHaveBeenCalled();
    });
  });

  it('notes how far it read the turn, and lets the extraction ask how far an earlier job did (#956)', async () => {
    mockRunTurn.mockResolvedValue(passResult({ sourceMessageId: 'line-2', readMessageIds: ['user-msg-1', 'line-1', 'line-2'] }));
    const job = buildJob();

    await handleMemoryExtraction(job as any);

    expect(recordTurnReadThrough).toHaveBeenCalledWith(job, ['user-msg-1', 'line-1', 'line-2']);
    await expect(mockRunTurn.mock.calls[0][1].earlierReadThrough('user-msg-1')).resolves.toBe('line-1');
    expect(turnReadThrough).toHaveBeenCalledWith(job, 'user-msg-1');
  });

  it('defaults a missing anchor to null', async () => {
    await handleMemoryExtraction(buildJob() as any);
    expect(mockRunTurn).toHaveBeenCalledWith(ctx, {
      turnOpenerMessageId: 'user-msg-1',
      extractionAnchorMessageId: null,
      extractAfterMessageId: null,
      earlierReadThrough: expect.any(Function),
    });
  });

  it('persists debug logs onto the latest assistant message of the turn, keeping its recall record', async () => {
    mockRunTurn.mockResolvedValue(passResult({
      createdIds: ['mem-9'],
      debugLogs: ['log entry'],
    }));

    await handleMemoryExtraction(buildJob() as any);

    expect(repositories.chats.updateMessage).toHaveBeenCalledWith('chat-1', 'assistant-msg-1', {
      debugMemoryLogs: ['[Recall] deliver: head 2', '[Recall:ring] mem-a mem-b', 'log entry'],
    });
  });

  // The write fails the whole job when the parent cannot make it, memories
  // included, and the transcript leaves out a line whose row is damaged.
  it('leaves the debug logs out when the transcript does not hold the line they go on', async () => {
    mockRunTurn.mockResolvedValue(passResult({ sourceMessageId: 'damaged-msg', debugLogs: ['log entry'] }));

    await handleMemoryExtraction(buildJob() as any);

    expect(repositories.chats.updateMessage).not.toHaveBeenCalled();
  });

  it('books the cheap-LLM tokens against the unit of work profile', async () => {
    mockRunTurn.mockResolvedValue(passResult({
      usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    }));

    await handleMemoryExtraction(buildJob() as any);

    expect(estimateMessageCost).toHaveBeenCalledWith('OPENAI', 'gpt-test', 100, 50);
    expect(createMemoryExtractionEvent).toHaveBeenCalledWith(
      'chat-1',
      { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
      'OPENAI',
      'gpt-test',
      0.01,
    );
  });

  it('emits no cost event when no tokens were spent', async () => {
    await handleMemoryExtraction(buildJob() as any);
    expect(createMemoryExtractionEvent).not.toHaveBeenCalled();
  });

  it('fails the job for a retry when a pass was lost to a timeout (bug 107)', async () => {
    mockRunTurn.mockResolvedValue(passResult({ timedOut: 1, debugLogs: ['lost'] }));

    await expect(handleMemoryExtraction(buildJob() as any)).rejects.toBeInstanceOf(CheapLLMTaskLostError);
    // Nothing is reported as a clean finish over the hole.
    expect(recordTurnReadThrough).not.toHaveBeenCalled();
    expect(repositories.chats.updateMessage).not.toHaveBeenCalled();
  });

  it.each([[2, false], [3, true]])('tells the extraction whether no retry follows (attempt %i of 3)', async (attempts, last) => {
    await handleMemoryExtraction({ ...buildJob(), attempts, maxAttempts: 3 } as any);
    expect(mockRunTurn.mock.calls[0][1].lastAttempt === true).toBe(last);
  });

  it('throws when the connection profile is missing', async () => {
    repositories.connections.findById.mockResolvedValue(null);
    await expect(handleMemoryExtraction(buildJob() as any)).rejects.toThrow(/Connection profile not found/);
    expect(mockBuildContext).not.toHaveBeenCalled();
  });

  it('returns silently when the chat has been deleted between enqueue and execution', async () => {
    mockBuildContext.mockRejectedValue(new ExtractionContextError('no-chat', 'Chat not found: chat-1'));
    await expect(handleMemoryExtraction(buildJob() as any)).resolves.toBeUndefined();
    expect(mockRunTurn).not.toHaveBeenCalled();
  });

  it('rethrows any other context failure', async () => {
    mockBuildContext.mockRejectedValue(new Error('database unavailable'));
    await expect(handleMemoryExtraction(buildJob() as any)).rejects.toThrow('database unavailable');
  });

  it('records nothing when the turn has no character contributions', async () => {
    mockRunTurn.mockResolvedValue(passResult({
      hadContributions: false,
      debugLogs: ['[Memory] Turn has no character contributions — nothing to extract'],
      usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
    }));
    await handleMemoryExtraction(buildJob() as any);
    expect(repositories.chats.updateMessage).not.toHaveBeenCalled();
    expect(createMemoryExtractionEvent).not.toHaveBeenCalled();
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('hands a turn whose opener was deleted to the turn its lines joined, with the attempts it has left (#1130)', async () => {
    mockRunTurn.mockResolvedValue(passResult({ hadContributions: false }));
    jest.mocked(joinedTurnOf).mockResolvedValueOnce({ turnOpenerMessageId: 'user-msg-0', lineIds: ['assistant-msg-1'] });
    await handleMemoryExtraction({ ...buildJob(), attempts: 2, maxAttempts: 3 } as any);
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(
      { chatId: 'chat-1', turnOpenerMessageId: 'user-msg-0', extractionAnchorMessageId: null, connectionProfileId: 'profile-1' },
      // Its profile is no newer than that of a job of the joined turn already waiting (L361).
      expect.objectContaining({ maxAttempts: 2, keepWaitingPayload: true }),
    );
    expect(recordTurnReadThrough).not.toHaveBeenCalled();
  });

  // In the job child, replacing a waiting job's payload can miss unseen.
  it('hands a reread on as a job of its own', async () => {
    mockRunTurn.mockResolvedValue(passResult({ hadContributions: false }));
    jest.mocked(joinedTurnOf).mockResolvedValueOnce({ turnOpenerMessageId: 'user-msg-0', lineIds: ['assistant-msg-1'] });
    await handleMemoryExtraction(buildJob({ backfill: true, reread: { messageIds: ['assistant-msg-1'], reason: 'message-edit' } }) as any);
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(
      expect.objectContaining({ turnOpenerMessageId: 'user-msg-0', reread: { messageIds: ['assistant-msg-1'], reason: 'message-edit', fromLinesOn: true } }),
      expect.objectContaining({ skipDedupCheck: true }),
    );
  });

  it('ends without a call when none of a reread\'s lines is left', async () => {
    jest.mocked(rereadStart).mockResolvedValueOnce(undefined);
    await handleMemoryExtraction(buildJob({ backfill: true, reread: { messageIds: ['gone'], reason: 'message-cascade', fromLinesOn: true } }) as any);
    expect(mockBuildContext).not.toHaveBeenCalled();
    expect(mockRunTurn).not.toHaveBeenCalled();
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('does not ask where the turn went when it was read', async () => {
    await handleMemoryExtraction(buildJob() as any);
    expect(joinedTurnOf).not.toHaveBeenCalled();
  });
});

describe('handleMemoryExtraction (fold catch-up)', () => {
  const foldJob = (overrides: Record<string, unknown> = {}) => ({
    id: 'job-2',
    payload: {
      chatId: 'chat-1',
      turnOpenerMessageId: null,
      extractionAnchorMessageId: null,
      connectionProfileId: 'profile-1',
      pass: 'episode-fold',
      ...overrides,
    },
  });

  const foldResult = (overrides: Record<string, unknown> = {}) => ({
    ...passResult({ pass: 'episode-fold' }),
    slices: 1,
    slicesDeferred: 0,
    cursorAdvancedTo: 'msg-60',
    ...overrides,
  });

  it('runs the named fold pass on the one context and enqueues nothing when the backlog is read', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult());

    await handleMemoryExtraction(foldJob() as any);

    expect(mockBuildContext).toHaveBeenCalledTimes(1);
    expect(mockRunFoldCatchup).toHaveBeenCalledWith(ctx, 'episode-fold', { ignoreIdle: false });
    expect(mockRunTurn).not.toHaveBeenCalled();
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('honours the legacy catch-up flags when no pass is named', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult({ pass: 'other-fold' }));
    await handleMemoryExtraction(foldJob({ pass: undefined, foldOtherCatchup: true, foldOtherIgnoreIdle: true }) as any);
    expect(mockRunFoldCatchup).toHaveBeenCalledWith(ctx, 'other-fold', { ignoreIdle: true });
  });

  it('continues a long backlog in a follow-up job keyed on the advanced cursor', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult({ slicesDeferred: 3, cursorAdvancedTo: 'msg-240' }));

    await handleMemoryExtraction(foldJob({ ignoreIdle: true }) as any);

    expect(enqueueMemoryExtraction).toHaveBeenCalledWith({
      chatId: 'chat-1',
      turnOpenerMessageId: null,
      extractionAnchorMessageId: null,
      connectionProfileId: 'profile-1',
      pass: 'episode-fold',
      cursor: 'msg-240',
      ignoreIdle: true,
    }, { keepWaitingPayload: true });
  });

  it('enqueues no follow-up when the rate limit deferred the backlog (review of PR 94)', async () => {
    mockRunFoldCatchup.mockResolvedValue(
      foldResult({ slicesDeferred: 2, cursorAdvancedTo: 'msg-60', skippedReason: 'rate-limited', rateDeferred: true }),
    );
    await handleMemoryExtraction(foldJob() as any);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });

  it('carries backfill onto the follow-up job', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult({ slicesDeferred: 3, cursorAdvancedTo: 'msg-240' }));
    await handleMemoryExtraction(foldJob({ backfill: true }) as any);
    expect(mockBuildContext).toHaveBeenCalledWith('chat-1', SINGLE_USER_ID, expect.objectContaining({ backfill: true }));
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(expect.objectContaining({ backfill: true, cursor: 'msg-240' }), { keepWaitingPayload: true });
  });

  it('hands a slice lost to a timeout to a follow-up once an earlier one was read (#1113)', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult({ timedOut: 1, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }));
    await handleMemoryExtraction(foldJob() as any);
    expect(enqueueMemoryExtraction).toHaveBeenCalledWith(expect.objectContaining({ pass: 'episode-fold', cursor: 'msg-60' }), { keepWaitingPayload: true });
    expect(createMemoryExtractionEvent).toHaveBeenCalledTimes(1);
  });

  it('fails for a retry, without a follow-up, when the first slice was lost to a timeout', async () => {
    mockRunFoldCatchup.mockResolvedValue(foldResult({ timedOut: 1, slicesDeferred: 2, cursorAdvancedTo: null }));
    await expect(handleMemoryExtraction(foldJob() as any)).rejects.toBeInstanceOf(CheapLLMTaskLostError);
    expect(enqueueMemoryExtraction).not.toHaveBeenCalled();
  });
});
