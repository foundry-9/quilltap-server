/**
 * POST /api/v1/system/jobs starts only the job types an operator may start by
 * hand (`OPERATOR_JOB_PAYLOAD_SCHEMAS`, `lib/schemas/job.types.ts`), each with
 * its payload parsed by the type's schema. Runs through the real request
 * middleware and the real queue service, with the repositories mocked.
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/auth/session', () => ({
  getServerSession: jest.fn(async () => ({ user: { id: 'ffffffff-ffff-ffff-ffff-ffffffffffff' } })),
}));
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: jest.fn().mockReturnValue(true),
    waitForReady: jest.fn().mockResolvedValue(true),
    getPhase: jest.fn().mockReturnValue('complete'),
    isPepperResolved: jest.fn().mockReturnValue(true),
    getPepperState: jest.fn().mockReturnValue('resolved'),
    isLockedMode: jest.fn().mockReturnValue(false),
    getStartupStop: jest.fn().mockReturnValue(null),
  },
}));
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
  getRepositoriesSafe: jest.fn(),
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/background-jobs', () => {
  const queue = jest.requireActual('@/lib/background-jobs/queue-service') as Record<string, unknown>;
  return {
    ...queue,
    ensureProcessorRunning: jest.fn(),
    getProcessorStatus: jest.fn(() => ({})),
  };
});
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

import { OPERATOR_JOB_TYPES } from '@/lib/schemas/job.types';
import { laneForJob, priorityForLane } from '@/lib/background-jobs/job-lanes';

const { POST } = require('@/server/routes/v1/system/jobs/route');
const factory = require('@/lib/repositories/factory');

const PROFILE_ID = '3f1c2a4e-8b7d-4c6e-9a1f-2b3c4d5e6f70';
const CHAT_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

let created: Array<{ type: string; payload: Record<string, unknown>; priority?: number }>;

beforeEach(() => {
  jest.clearAllMocks();
  created = [];
  const repos = {
    users: { findById: jest.fn(async (id: string) => ({ id })) },
    embeddingProfiles: { findDefault: jest.fn(async () => ({ id: PROFILE_ID })) },
    backgroundJobs: {
      create: jest.fn(async (row: { type: string; payload: Record<string, unknown>; priority?: number }) => {
        created.push({ type: row.type, payload: row.payload, priority: row.priority });
        return { id: `job-${created.length}`, ...row };
      }),
      findAbsorbers: jest.fn(async () => []),
      findPendingDedupeCandidates: jest.fn(async () => []),
    },
  };
  factory.getRepositories.mockReturnValue(repos);
  factory.getRepositoriesSafe.mockResolvedValue(repos);
});

function post(body: unknown): Promise<Response> {
  return POST(
    new Request('http://localhost:3000/api/v1/system/jobs', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
  );
}

describe('POST /api/v1/system/jobs', () => {
  it('refuses a type that is not on the list, enqueues nothing, and names the list', async () => {
    const res = await post({ type: 'MEMORY_EXTRACTION', payload: { chatId: CHAT_ID } });

    expect(res.status).toBe(400);
    const body = await res.json();
    for (const type of OPERATOR_JOB_TYPES) expect(body.error).toContain(type);
    expect(body.details).toEqual({ startableTypes: OPERATOR_JOB_TYPES });
    expect(created).toEqual([]);
  });

  it('refuses a type that is not a job type at all', async () => {
    const res = await post({ type: 'NO_SUCH_JOB', payload: {} });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('EMBEDDING_REINDEX_ALL');
    expect(created).toEqual([]);
  });

  it('enqueues a listed type with a valid payload', async () => {
    const res = await post({ type: 'EMBEDDING_REINDEX_ALL', payload: { profileId: PROFILE_ID, scope: 'mismatched-dim' } });

    expect(res.status).toBe(201);
    expect(created.map(({ type, payload }) => ({ type, payload }))).toEqual([
      { type: 'EMBEDDING_REINDEX_ALL', payload: { profileId: PROFILE_ID, scope: 'mismatched-dim' } },
    ]);
  });

  it('enqueues a listed type that takes no payload', async () => {
    const res = await post({ type: 'REGENERATE_CONVERSATION_SUMMARIES', payload: {} });
    expect(res.status).toBe(201);
    expect(created.map((c) => c.type)).toEqual(['REGENERATE_CONVERSATION_SUMMARIES']);
  });

  it('starts a log cleanup by the saved settings, with no retention of its own', async () => {
    const res = await post({ type: 'LLM_LOG_CLEANUP', payload: {} });
    expect(res.status).toBe(201);
    expect(created).toHaveLength(1);
    expect(created[0].payload).not.toHaveProperty('llmRetentionDays');
    expect(created[0].payload).not.toHaveProperty('logRetentionDays');
    expect(created[0].payload).not.toHaveProperty('retentionDays');
    // #612: the payload carries no owner; the handler never read one.
    expect(created[0].payload).not.toHaveProperty('userId');
  });

  it('refuses a lane in the body, so a job cannot be put ahead of a chat turn (#612)', async () => {
    const res = await post({ type: 'EMBEDDING_REINDEX_ALL', payload: { profileId: PROFILE_ID }, lane: 'foreground' });
    expect(res.status).toBe(400);
    expect(created).toEqual([]);
  });

  it("runs a listed type in its own lane (#612)", async () => {
    const res = await post({ type: 'EMBEDDING_REINDEX_ALL', payload: { profileId: PROFILE_ID } });
    expect(res.status).toBe(201);
    expect(created[0].priority).toBe(priorityForLane(laneForJob('EMBEDDING_REINDEX_ALL', { profileId: PROFILE_ID })));
    expect(priorityForLane('foreground')).not.toBe(created[0].priority);
  });

  it.each([
    ['a field the schema does not know', { type: 'CONVERSATION_RENDER', payload: { chatId: CHAT_ID, path: '/tmp/x' } }],
    ['an id that is not an id', { type: 'EMBEDDING_REFIT', payload: { profileId: 'not-an-id' } }],
    ['a missing id', { type: 'EMBEDDING_REAPPLY_PROFILE', payload: {} }],
    ['a flag that is not a flag', { type: 'CONVERSATION_RENDER', payload: { chatId: CHAT_ID, fullReembed: 'yes' } }],
    ['a retention number on the log cleanup', { type: 'LLM_LOG_CLEANUP', payload: { llmRetentionDays: 1 } }],
  ])('refuses a listed type with %s, and enqueues nothing', async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(created).toEqual([]);
  });
});
