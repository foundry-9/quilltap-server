/**
 * The refusal ledger in the forked job child.
 *
 * A child cannot read back what it wrote, and two jobs for the same chat can
 * race, so the child must only *send* the increment and never run the
 * auto-switch check. The increment travels at once, outside the job's batch,
 * and the parent makes the check where it lands (`applyAlwaysWrite` →
 * `maybeAutoSwitchAfterRefusal`, covered in job-dispatcher-apply.test.ts). This
 * test drives the child half through the real proxy.
 */

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  const mock = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(),
  };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  }),
}));

jest.mock('@/lib/services/concierge-notifications/writer', () => ({
  postConciergeManualAnnouncement: jest.fn(async () => null),
}));

// In the child runtime `@/lib/repositories/factory` returns the child proxy.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () =>
    require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy(),
}));

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  sendToChild: jest.fn(() => true),
  notifyChild: jest.fn(),
}));

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories';
import {
  runWithJobScope,
  flushPendingWrites,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { classifyWriteTarget } from '@/lib/background-jobs/host/write-partition';
import { chatsWithDangerVerdicts } from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { recordModerationRefusal } from '@/lib/services/dangerous-content/refusal-ledger';

const mockedRepoSource = mockedRealRepositories as jest.MockedFunction<typeof mockedRealRepositories>;

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
});

afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

describe('child proxy — the refusal ledger', () => {
  it('sends the increment at once, decides nothing, and leaves the check to the parent', async () => {
    const repos = {
      chats: {
        incrementModerationRefusalCount: jest.fn().mockResolvedValue(99),
        findById: jest.fn(),
        update: jest.fn(),
      },
    };
    mockedRepoSource.mockReturnValue(repos as never);

    const sent: ChildWritePayload[] = [];
    const batch = await runWithJobScope('job-ledger', async () => {
      const result = await recordModerationRefusal({
        chatId: 'chat-7',
        kind: 'image',
        purpose: 'lantern',
        refusedProfileId: 'p-1',
        refusedProfileName: 'House Painter',
        provider: 'GOOGLE',
        modelName: 'gemini-2.5-flash-image',
        evidence: 'typed-error',
        rerouted: true,
      });
      expect(result).toEqual({ count: null, switched: false });
      return flushPendingWrites();
    }, undefined, (write) => sent.push(write));

    // Sent, never run on the readonly child connection; no switch check read anything.
    expect(repos.chats.incrementModerationRefusalCount).not.toHaveBeenCalled();
    expect(repos.chats.findById).not.toHaveBeenCalled();
    expect(repos.chats.update).not.toHaveBeenCalled();

    // Not in the batch, so a job that then fails does not lose it.
    expect(batch).toEqual([]);
    expect(sent).toEqual([{
      method: 'chats.incrementModerationRefusalCount',
      args: ['chat-7', expect.any(String), { provider: 'GOOGLE', modelName: 'gemini-2.5-flash-image' }],
    }]);
    expect(classifyWriteTarget(sent[0].method)).toBe('main');
  });

  it("buffers the classifier's verdict as telemetry and leaves the switch to the parent hook", async () => {
    const repos = { chats: { setDangerClassification: jest.fn(), findById: jest.fn(), setConciergeMode: jest.fn() } };
    mockedRepoSource.mockReturnValue(repos as never);
    const verdict = { score: 0.9, threshold: 0.7, categories: [{ category: 'sexual', score: 0.9 }], providerName: 'OPENAI' };
    const telemetry = (dangerous: boolean) => ({
      isDangerousChat: dangerous, dangerScore: dangerous ? 0.9 : 0.1, dangerCategories: [],
      dangerClassifiedAt: 't', dangerClassifiedAtMessageCount: 3,
    });

    const writes = await runWithJobScope('job-classify', async () => {
      const chats = (require('@/lib/repositories/factory').getRepositories() as {
        chats: { setDangerClassification: (...args: unknown[]) => unknown };
      }).chats;
      await chats.setDangerClassification('chat-8', telemetry(true), verdict);
      await chats.setDangerClassification('chat-9', telemetry(false), null);
      return flushPendingWrites();
    });

    expect(repos.chats.setDangerClassification).not.toHaveBeenCalled();
    expect(repos.chats.setConciergeMode).not.toHaveBeenCalled();
    expect(writes.map((w) => w.method)).toEqual(['chats.setDangerClassification', 'chats.setDangerClassification']);
    // Only the dangerous verdict reaches the parent's switch, carrying its details.
    expect([...chatsWithDangerVerdicts(writes)]).toEqual([['chat-8', verdict]]);
  });
});
