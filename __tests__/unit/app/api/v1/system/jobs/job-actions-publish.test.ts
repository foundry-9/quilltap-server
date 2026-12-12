/**
 * The operator actions on one job (delete, pause, resume) tell the toolbar
 * chips the queue changed, as every other queue chokepoint does: without the
 * `jobs` hint a chip keeps a deleted job's failure mark until some other job
 * moves. A refused action changes nothing and publishes nothing.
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
jest.mock('@/lib/background-jobs', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));

const { DELETE, POST } = require('@/app/api/v1/system/jobs/[id]/route');
const factory = require('@/lib/repositories/factory');
const { publishRealtime } = require('@/lib/realtime/bus');
const { ensureProcessorRunning } = require('@/lib/background-jobs');

const JOB_ID = '11111111-1111-4111-8111-111111111111';
const url = (query = '') => `http://localhost:3000/api/v1/system/jobs/${JOB_ID}${query}`;
const ctx = { params: Promise.resolve({ id: JOB_ID }) };

let job: { id: string; type: string; status: string };
let backgroundJobs: Record<string, jest.Mock>;

beforeEach(() => {
  jest.clearAllMocks();
  job = { id: JOB_ID, type: 'EMBEDDING_REFIT', status: 'FAILED' };
  backgroundJobs = {
    findById: jest.fn(async () => job),
    delete: jest.fn(async () => true),
    pause: jest.fn(async () => ({ ...job, status: 'PAUSED' })),
    resume: jest.fn(async () => ({ ...job, status: 'PENDING' })),
  };
  const repos = {
    users: { findById: jest.fn(async (id: string) => ({ id })) },
    backgroundJobs,
  };
  factory.getRepositories.mockReturnValue(repos);
  factory.getRepositoriesSafe.mockResolvedValue(repos);
});

describe('DELETE /api/v1/system/jobs/[id]', () => {
  it('publishes the jobs hint when a failed job is deleted', async () => {
    const res: Response = await DELETE(new NextRequest(url(), { method: 'DELETE' }), ctx);

    expect(res.status).toBe(200);
    expect(backgroundJobs.delete).toHaveBeenCalledWith(JOB_ID);
    expect(publishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('publishes nothing when the job is processing and the delete is refused', async () => {
    job.status = 'PROCESSING';

    const res: Response = await DELETE(new NextRequest(url(), { method: 'DELETE' }), ctx);

    expect(res.status).toBe(400);
    expect(backgroundJobs.delete).not.toHaveBeenCalled();
    expect(publishRealtime).not.toHaveBeenCalled();
  });

  it('publishes nothing when the job does not exist', async () => {
    backgroundJobs.findById.mockResolvedValue(null);

    const res: Response = await DELETE(new NextRequest(url(), { method: 'DELETE' }), ctx);

    expect(res.status).toBe(404);
    expect(publishRealtime).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/system/jobs/[id]?action=', () => {
  it('publishes the jobs hint when a failed job is paused', async () => {
    const res: Response = await POST(new NextRequest(url('?action=pause'), { method: 'POST' }), ctx);

    expect(res.status).toBe(200);
    expect(backgroundJobs.pause).toHaveBeenCalledWith(JOB_ID);
    expect(publishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('publishes the jobs hint when a paused job is resumed', async () => {
    job.status = 'PAUSED';

    const res: Response = await POST(new NextRequest(url('?action=resume'), { method: 'POST' }), ctx);

    expect(res.status).toBe(200);
    expect(backgroundJobs.resume).toHaveBeenCalledWith(JOB_ID);
    expect(ensureProcessorRunning).toHaveBeenCalled();
    expect(publishRealtime).toHaveBeenCalledWith('jobs');
  });

  it('publishes nothing when the pause is refused', async () => {
    job.status = 'COMPLETED';

    const res: Response = await POST(new NextRequest(url('?action=pause'), { method: 'POST' }), ctx);

    expect(res.status).toBe(400);
    expect(backgroundJobs.pause).not.toHaveBeenCalled();
    expect(publishRealtime).not.toHaveBeenCalled();
  });
});
