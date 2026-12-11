/**
 * GET /api/v1/system/jobs answers the toolbar chips: `activeByKind` (running
 * jobs merged with inline work), `startedByKind`, and `failedByKind`, the
 * repository's count of failed jobs with attempts left. Runs through the real
 * request middleware and the real queue service, with the repositories mocked.
 *
 * @jest-environment node
 */

import { describe, it, expect, beforeEach } from '@jest/globals';
import { NextRequest } from 'next/server';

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
    getProcessorStatus: jest.fn(() => ({ running: true })),
  };
});
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

const { GET } = require('@/app/api/v1/system/jobs/route');
const factory = require('@/lib/repositories/factory');

const zero = { memory: 0, embedding: 0, summary: 0, danger: 0, image: 0 };

beforeEach(() => {
  jest.clearAllMocks();
  const repos = {
    users: { findById: jest.fn(async (id: string) => ({ id })) },
    backgroundJobs: {
      getStats: jest.fn(async () => ({ pending: 2, processing: 1, completed: 0, failed: 3, dead: 4, paused: 0, held: 1 })),
      getActiveCountsByKind: jest.fn(async () => ({ ...zero, memory: 2, embedding: 1 })),
      getFailedCountsByKind: jest.fn(async () => ({ ...zero, memory: 1, image: 2 })),
    },
  };
  factory.getRepositories.mockReturnValue(repos);
  factory.getRepositoriesSafe.mockResolvedValue(repos);
});

describe('GET /api/v1/system/jobs', () => {
  it('returns failedByKind beside activeByKind', async () => {
    const res: Response = await GET(new NextRequest('http://localhost:3000/api/v1/system/jobs'));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.activeByKind).toEqual(expect.objectContaining({ memory: 2, embedding: 1 }));
    expect(body.failedByKind).toEqual({ ...zero, memory: 1, image: 2 });
    expect(body.startedByKind).toBeDefined();
  });
});
