/**
 * A long chat with too few turns to summarize is classified, and the danger
 * scan stops queueing summaries for it (#924). The real scan, queue service,
 * summary handler, fold gate and classification handler run against an
 * in-memory queue and chat; only the model call is mocked.
 */

import { runScheduledDangerScan } from '@/lib/background-jobs/scheduled-danger-scan';
import { handleContextSummary } from '@/lib/background-jobs/handlers/context-summary';
import { handleChatDangerClassification } from '@/lib/background-jobs/handlers/chat-danger-classification';
import { classifyContent } from '@/lib/services/dangerous-content/gatekeeper.service';
import { getInstanceSettings } from '@/lib/instance-settings';
import { getRepositories } from '@/lib/repositories/factory';
import type { BackgroundJob } from '@/lib/schemas/types';

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
}));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/services/dangerous-content/gatekeeper.service', () => ({ classifyContent: jest.fn() }));

const PROFILE = { id: 'profile-1', provider: 'OPENAI', modelName: 'cheap-model' };

let jobs: BackgroundJob[];
let chat: Record<string, unknown>;

/** 60 messages, four of them the user's. */
const messages = Array.from({ length: 60 }, (_, i) => ({
  id: `m${i}`,
  type: 'message',
  role: i % 15 === 0 ? 'USER' : 'ASSISTANT',
  content: `Line ${i} about the lighthouse.`,
  createdAt: new Date(Date.parse('2026-07-14T09:00:00.000Z') + i * 60_000).toISOString(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  jobs = [];
  chat = {
    id: 'chat-1',
    title: 'The lighthouse',
    participants: [{ id: 'p1', type: 'CHARACTER', characterId: 'char-1', controlledBy: 'llm', connectionProfileId: 'profile-1' }],
    contextSummary: null,
    scenarioText: null,
    messageCount: messages.length,
    isDangerousChat: null,
    dangerClassifiedAtMessageCount: null,
  };
  jest.mocked(getInstanceSettings).mockResolvedValue({
    cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: true },
    conciergeSettings: {
      enabled: true,
      autoSwitchAfterRefusals: 2,
      newChatsStartAs: 'moderated',
      display: { mode: 'SHOW', showWarningBadges: true },
      preScreen: {
        enabled: false,
        threshold: 0.7,
        scanTextChat: true,
        scanImagePrompts: true,
        scanImageGeneration: false,
        summaryClassification: true,
      },
    },
  } as never);
  jest.mocked(classifyContent).mockResolvedValue({ verdict: 'clear', score: 0.1, categories: [], source: 'llm' } as never);
  jest.mocked(getRepositories).mockReturnValue({
    chats: {
      findAll: async () => [chat],
      findById: async () => ({ ...chat }),
      getMessages: async () => messages,
      update: async (_id: string, patch: Record<string, unknown>) => Object.assign(chat, patch),
      setDangerClassification: async (_id: string, patch: Record<string, unknown>) => { Object.assign(chat, patch); },
    },
    connections: { findAll: async () => [PROFILE], findById: async () => PROFILE },
    backgroundJobs: {
      findDangerClassificationRecords: async () => [],
      findAbsorbers: async (type: string, statuses: string[]) => jobs.filter(j => j.type === type && statuses.includes(j.status)),
      create: async (row: Omit<BackgroundJob, 'id'>) => {
        const job = { ...row, id: `job-${jobs.length + 1}` } as BackgroundJob;
        jobs.push(job);
        return job;
      },
    },
  } as never);
});

const pending = () => jobs.filter(j => j.status === 'PENDING').map(j => j.type);

async function run(type: string, handler: (job: BackgroundJob) => Promise<void>): Promise<void> {
  const job = jobs.find(j => j.type === type && j.status === 'PENDING')!;
  job.status = 'PROCESSING';
  await handler(job);
  job.status = 'COMPLETED';
}

describe('the danger scan over a long chat with few turns (#924)', () => {
  it('classifies it from its messages and queues no second summary', async () => {
    await runScheduledDangerScan();
    expect(pending()).toEqual(['CONTEXT_SUMMARY']);

    await run('CONTEXT_SUMMARY', handleContextSummary);
    expect(chat.contextSummary).toBeNull();
    expect(pending()).toEqual(['CHAT_DANGER_CLASSIFICATION']);

    await run('CHAT_DANGER_CLASSIFICATION', handleChatDangerClassification);
    expect(classifyContent).toHaveBeenCalledTimes(1);
    expect(chat.isDangerousChat).toBe(false);

    await runScheduledDangerScan();
    expect(pending()).toEqual([]);
  });

  it('queues one summary however many scans pass while it waits', async () => {
    await runScheduledDangerScan();
    await runScheduledDangerScan();
    expect(pending()).toEqual(['CONTEXT_SUMMARY']);
  });
});
