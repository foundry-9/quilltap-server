import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { BackgroundJobResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';
import {
  configureQueryTestBed,
  createTestQueryClient,
  inContext,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../../testing/query-harness';
import { DialogService, type ConfirmOptions } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { FALLBACK_POLL_INTERVAL_MS, injectTasksQueue, type TasksQueue } from './tasks-queue';
import type { QueueData } from './types';

const QUEUE_URL = '/api/v1/system/tools?action=tasks-queue';
const JOB_ID = 'job-oilcan';

function queueBody(overrides: Partial<QueueData> = {}): QueueData {
  return {
    stats: { pending: 1, processing: 0, failed: 0, completed: 4, dead: 0, paused: 0, held: 0, activeTotal: 1 },
    jobs: [],
    totalEstimatedTokens: 1200,
    processorStatus: { running: true, processing: false, embeddingInFlight: 0, embeddingConcurrency: 1 },
    maxConcurrentJobs: 4,
    ...overrides,
  };
}

const storedJob = {
  id: JOB_ID,
  type: 'TITLE_UPDATE',
  status: 'PENDING',
  payload: { chatId: 'chat-brass' },
  priority: 400,
  attempts: 0,
  maxAttempts: 3,
  scheduledAt: '2026-03-01T10:00:00.000Z',
  createdAt: '2026-03-01T10:00:00.000Z',
  updatedAt: '2026-03-01T10:00:00.000Z',
} as BackgroundJobResponse['job'];

describe('injectTasksQueue', () => {
  let queryClient: QueryClient;
  const connected = signal(false);
  const confirm = vi.fn<(options: ConfirmOptions) => Promise<boolean>>();
  const toastError = vi.fn<(message: string) => string>();

  /** Stub `fetch`, make the queue, and wait for its first read. */
  async function setup(routes: Record<string, RouteAnswer> = {}) {
    const fetched = routedFetch({ [`GET ${QUEUE_URL}`]: queueBody(), ...routes });
    vi.stubGlobal('fetch', fetched.fetchImpl);
    const queue = inContext(() => injectTasksQueue());
    await vi.waitFor(() => {
      TestBed.tick();
      expect(queue.loading()).toBe(false);
    });
    return { queue, requests: fetched.requests };
  }

  /** The requests made, as "METHOD address". */
  const asked = (requests: { method: string; url: string }[]) => requests.map((r) => `${r.method} ${r.url}`);
  const refused = (body: unknown) => () => jsonResponse(body, 400);

  beforeEach(() => {
    connected.set(false);
    confirm.mockReset().mockResolvedValue(true);
    toastError.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [
      {
        provide: RealtimeService,
        useValue: {
          connected,
          refetchInterval: (pollMs: number | false) => (pollMs === false || connected() ? false : pollMs),
        },
      },
      { provide: DialogService, useValue: { confirm } },
      { provide: ToastService, useValue: { error: toastError } },
    ]);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('the read', () => {
    it('reads the queue once, under the shared key, with the signal forwarded', async () => {
      const { queue, requests } = await setup();
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`]);
      expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
      expect(queue.data()).toEqual(queueBody());
      expect(queryClient.getQueryData(queryKeys.system.tasksQueue)).toEqual(queueBody());
      expect(queue.error()).toBeNull();
    });

    it('has no data and is loading until the first answer', () => {
      vi.stubGlobal('fetch', () => new Promise<Response>(() => {}));
      const queue = inContext(() => injectTasksQueue());
      TestBed.tick();
      expect(queue.data()).toBeNull();
      expect(queue.loading()).toBe(true);
    });

    it('puts a failed read in the error line, and clears it when a read succeeds', async () => {
      let fail = true;
      const { queue } = await setup({
        [`GET ${QUEUE_URL}`]: () => (fail ? jsonResponse({ error: 'The ledger is shut' }, 500) : queueBody()),
      });
      await vi.waitFor(() => {
        TestBed.tick();
        expect(queue.error()).toBe(`Request to ${QUEUE_URL} failed: 500 `);
      });

      fail = false;
      await queue.fetchQueueStatus();
      TestBed.tick();
      expect(queue.error()).toBeNull();
      expect(queue.data()).toEqual(queueBody());
    });

    it('fetchQueueStatus reads the queue again', async () => {
      const { queue, requests } = await setup();
      await queue.fetchQueueStatus();
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`, `GET ${QUEUE_URL}`]);
    });
  });

  describe('the fallback poll', () => {
    async function start() {
      vi.useFakeTimers();
      const fetched = routedFetch({ [`GET ${QUEUE_URL}`]: queueBody() });
      vi.stubGlobal('fetch', fetched.fetchImpl);
      const queue: TasksQueue = inContext(() => injectTasksQueue());
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
      expect(fetched.requests).toHaveLength(1);
      return { queue, requests: fetched.requests };
    }

    async function wait(ms: number) {
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(ms);
      TestBed.tick();
    }

    it('is off to begin with: nothing is asked again, even with the socket down', async () => {
      const { queue, requests } = await start();
      expect(queue.autoRefresh()).toBe(false);
      await wait(FALLBACK_POLL_INTERVAL_MS * 3);
      expect(requests).toHaveLength(1);
    });

    it('asks every five seconds once switched on, while the socket is down', async () => {
      const { queue, requests } = await start();
      queue.autoRefresh.set(true);
      await wait(FALLBACK_POLL_INTERVAL_MS);
      expect(requests).toHaveLength(2);
      await wait(FALLBACK_POLL_INTERVAL_MS);
      expect(requests).toHaveLength(3);
    });

    it('does nothing while the socket is up', async () => {
      connected.set(true);
      const { queue, requests } = await start();
      queue.autoRefresh.set(true);
      await wait(FALLBACK_POLL_INTERVAL_MS * 3);
      expect(requests).toHaveLength(1);
    });
  });

  describe('starting and stopping the processor', () => {
    it.each(['start', 'stop'] as const)('%s posts its action, then reads the queue again', async (action) => {
      const address = `POST /api/v1/system/tools?action=tasks-queue-${action}`;
      const { queue, requests } = await setup({ [address]: { success: true } });
      const done = queue.controlQueue(action);
      expect(queue.controlLoading()).toBe(true);
      await done;
      expect(queue.controlLoading()).toBe(false);
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`, address, `GET ${QUEUE_URL}`]);
      expect(queue.error()).toBeNull();
    });

    it('a refusal goes in the error line, with no toast', async () => {
      const { queue, requests } = await setup({
        'POST /api/v1/system/tools?action=tasks-queue-stop': refused({ error: 'Not now' }),
      });
      await queue.controlQueue('stop');
      expect(queue.error()).toBe('Failed to stop queue');
      expect(queue.controlLoading()).toBe(false);
      expect(toastError).not.toHaveBeenCalled();
      expect(requests).toHaveLength(2);
    });
  });

  describe('the concurrency cap', () => {
    const address = 'POST /api/v1/system/tools?action=job-concurrency';

    it('posts the number, then reads the queue again', async () => {
      const { queue, requests } = await setup({ [address]: { success: true } });
      await queue.saveConcurrency(12);
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`, address, `GET ${QUEUE_URL}`]);
      expect(requests[1]?.body).toEqual({ concurrency: 12 });
    });

    it("a refusal shows the server's sentence, else the fallback, with no toast", async () => {
      let body: unknown = { error: 'Thirty-two is the limit' };
      const { queue } = await setup({ [address]: () => jsonResponse(body, 400) });
      await queue.saveConcurrency(40);
      expect(queue.error()).toBe('Thirty-two is the limit');

      body = {};
      await queue.saveConcurrency(40);
      expect(queue.error()).toBe('Failed to set concurrency');
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe('a job', () => {
    const jobAddress = `/api/v1/system/jobs/${JOB_ID}`;

    it('viewJob fetches the stored row and opens the dialog on it', async () => {
      const { queue, requests } = await setup({ [`GET ${jobAddress}`]: { job: storedJob } });
      const done = queue.viewJob(JOB_ID);
      expect(queue.jobActionLoading()).toBe(JOB_ID);
      await done;
      expect(queue.jobActionLoading()).toBeNull();
      expect(queue.selectedJob()).toEqual(storedJob);
      expect(queue.showJobDialog()).toBe(true);
      // Looking at a job changes nothing, so the queue is not read again.
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`, `GET ${jobAddress}`]);
    });

    it('viewJob that fails says so in the error line and in a toast', async () => {
      const { queue } = await setup();
      await queue.viewJob(JOB_ID);
      expect(queue.error()).toBe('Failed to fetch job details');
      expect(toastError).toHaveBeenCalledExactlyOnceWith('Failed to fetch job details');
      expect(queue.showJobDialog()).toBe(false);
      expect(queue.jobActionLoading()).toBeNull();
    });

    it.each([
      ['pause', 'Failed to pause job'],
      ['resume', 'Failed to resume job'],
    ] as const)('%s posts its action, then reads the queue again', async (action, fallback) => {
      const address = `POST ${jobAddress}?action=${action}`;
      let refuse: unknown = null;
      const { queue, requests } = await setup({
        [address]: () => (refuse ? jsonResponse(refuse, 409) : { success: true }),
      });
      const act = (id: string) => (action === 'pause' ? queue.pauseJob(id) : queue.resumeJob(id));

      const done = act(JOB_ID);
      expect(queue.jobActionLoading()).toBe(JOB_ID);
      await done;
      expect(queue.jobActionLoading()).toBeNull();
      expect(asked(requests)).toEqual([`GET ${QUEUE_URL}`, address, `GET ${QUEUE_URL}`]);
      expect(toastError).not.toHaveBeenCalled();

      // A refusal with a sentence shows it; one without shows the fallback.
      refuse = { error: 'That errand is already under way' };
      await act(JOB_ID);
      expect(queue.error()).toBe('That errand is already under way');
      expect(toastError).toHaveBeenLastCalledWith('That errand is already under way');

      refuse = {};
      await act(JOB_ID);
      expect(queue.error()).toBe(fallback);
      expect(toastError).toHaveBeenLastCalledWith(fallback);
    });

    it('deleteJob asks first, naming the act, and does nothing when the answer is no', async () => {
      confirm.mockResolvedValue(false);
      const { queue, requests } = await setup({ [`DELETE ${jobAddress}`]: { success: true } });
      await queue.deleteJob(JOB_ID);
      expect(confirm).toHaveBeenCalledExactlyOnceWith({
        body: 'Strike this errand from the queue? Once struck, it cannot be restored.',
        confirmLabel: 'Delete task',
        tone: 'danger',
      });
      expect(requests).toHaveLength(1);
      expect(queue.jobActionLoading()).toBeNull();
    });

    it('deleteJob deletes, closes the dialog when it showed that job, and reads the queue again', async () => {
      const { queue, requests } = await setup({
        [`GET ${jobAddress}`]: { job: storedJob },
        [`DELETE ${jobAddress}`]: { success: true },
      });
      await queue.viewJob(JOB_ID);
      await queue.deleteJob(JOB_ID);
      expect(asked(requests)).toEqual([
        `GET ${QUEUE_URL}`,
        `GET ${jobAddress}`,
        `DELETE ${jobAddress}`,
        `GET ${QUEUE_URL}`,
      ]);
      expect(queue.showJobDialog()).toBe(false);
      expect(queue.selectedJob()).toBeNull();
    });

    it('deleteJob of another job leaves the dialog as it is', async () => {
      const { queue } = await setup({
        [`GET ${jobAddress}`]: { job: storedJob },
        'DELETE /api/v1/system/jobs/job-spanner': { success: true },
      });
      await queue.viewJob(JOB_ID);
      await queue.deleteJob('job-spanner');
      expect(queue.showJobDialog()).toBe(true);
      expect(queue.selectedJob()).toEqual(storedJob);
    });

    it('deleteJob that fails says so in the error line and in a toast', async () => {
      const { queue } = await setup({ [`DELETE ${jobAddress}`]: refused({}) });
      await queue.deleteJob(JOB_ID);
      expect(queue.error()).toBe('Failed to delete job');
      expect(toastError).toHaveBeenCalledExactlyOnceWith('Failed to delete job');
      expect(queue.jobActionLoading()).toBeNull();
    });

    it('an action clears the error line before it runs', async () => {
      const { queue } = await setup({ [`POST ${jobAddress}?action=pause`]: { success: true } });
      await queue.viewJob('job-missing');
      expect(queue.error()).toBe('Failed to fetch job details');
      await queue.pauseJob(JOB_ID);
      expect(queue.error()).toBeNull();
    });
  });
});
