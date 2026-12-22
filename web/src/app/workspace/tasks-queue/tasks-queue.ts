/**
 * The Tasks Queue card's state and its calls: the port of `useTasksQueue`
 * (`components/tools/tasks-queue/hooks/useTasksQueue.ts`).
 *
 * The queue is pushed: the server's `jobs` topic fires on every enqueue,
 * claim, completion, failure and cancellation, and the realtime service
 * invalidates `queryKeys.system.tasksQueue`. `autoRefresh` is therefore not
 * what keeps the list current: it is the fallback-poll switch, and only does
 * anything while the socket is down.
 */

import { computed, effect, inject, signal, untracked, type Signal, type WritableSignal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { errorSentence } from '@/lib/api/contract/errors';
import type { BackgroundJobResponse } from '@/lib/api/contract/responses/system';
import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { BackgroundJob } from '@/lib/schemas/job.types';

import { RealtimeService } from '../../data/realtime.service';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import type { QueueData } from './types';

/** Fallback poll cadence, used only while the realtime socket is down. */
export const FALLBACK_POLL_INTERVAL_MS = 5000;

/** What {@link injectTasksQueue} gives the card. */
export interface TasksQueue {
  /** The queue as last read; null until the first answer. */
  readonly data: Signal<QueueData | null>;
  /** The first read is in flight. */
  readonly loading: Signal<boolean>;
  /** The last failure, of the read or of an action; null when there is none. */
  readonly error: Signal<string | null>;
  /** The fallback-poll switch. */
  readonly autoRefresh: WritableSignal<boolean>;
  /** A start or stop of the processor is in flight. */
  readonly controlLoading: Signal<boolean>;
  /** The job the details dialog shows. */
  readonly selectedJob: WritableSignal<BackgroundJob | null>;
  /** The id of the job an action is in flight for. */
  readonly jobActionLoading: Signal<string | null>;
  /** Whether the details dialog is open. */
  readonly showJobDialog: WritableSignal<boolean>;
  fetchQueueStatus: () => Promise<void>;
  controlQueue: (action: 'start' | 'stop') => Promise<void>;
  saveConcurrency: (value: number) => Promise<void>;
  viewJob: (jobId: string) => Promise<void>;
  pauseJob: (jobId: string) => Promise<void>;
  resumeJob: (jobId: string) => Promise<void>;
  deleteJob: (jobId: string) => Promise<void>;
}

/** Call it in an injection context. */
export function injectTasksQueue(): TasksQueue {
  const realtime = inject(RealtimeService);
  const dialogs = inject(DialogService);
  const toasts = inject(ToastService);

  const autoRefresh = signal(false);
  const controlLoading = signal(false);
  const selectedJob = signal<BackgroundJob | null>(null);
  const jobActionLoading = signal<string | null>(null);
  const showJobDialog = signal(false);

  const query = injectQuery(() => ({
    queryKey: queryKeys.system.tasksQueue,
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<QueueData>('/api/v1/system/tools?action=tasks-queue', { signal: abort }),
    refetchInterval: realtime.refetchInterval(autoRefresh() ? FALLBACK_POLL_INTERVAL_MS : false),
  }));

  /** The query's refetch: the handlers call it to read the queue again after a write. */
  const mutateQueue = () => query.refetch();

  const error = signal<string | null>(null);

  // The query's error is copied into the error line, which the handlers also set.
  effect(() => {
    const loadError = query.error();
    untracked(() => error.set(loadError ? getErrorMessage(loadError) : null));
  });

  /**
   * A job action failed (#327): say so in the card's error line and in a
   * toast, rather than letting the button simply stop spinning.
   */
  const reportJobActionFailure = (err: unknown, fallback: string) => {
    const errorMessage = apiErrorMessage(err, fallback);
    error.set(errorMessage);
    toasts.error(errorMessage);
    console.error(fallback, { error: errorMessage });
  };

  const fetchQueueStatus = async () => {
    await mutateQueue();
  };

  const controlQueue = async (action: 'start' | 'stop') => {
    try {
      controlLoading.set(true);
      error.set(null);

      const res = await fetch(`/api/v1/system/tools?action=tasks-queue-${action}`, { method: 'POST' });

      if (!res.ok) {
        throw new Error(`Failed to ${action} queue`);
      }

      await res.json();

      // Read the queue again for the processor's new state.
      await mutateQueue();
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      error.set(errorMessage);
      console.error(`Failed to ${action} queue`, { error: errorMessage });
    } finally {
      controlLoading.set(false);
    }
  };

  const saveConcurrency = async (value: number) => {
    try {
      error.set(null);
      const res = await fetch('/api/v1/system/tools?action=job-concurrency', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ concurrency: value }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(errorSentence(data) ?? 'Failed to set concurrency');
      }

      await mutateQueue();
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      error.set(errorMessage);
      console.error('Failed to set job concurrency', { error: errorMessage });
    }
  };

  const viewJob = async (jobId: string) => {
    try {
      jobActionLoading.set(jobId);
      error.set(null);
      const res = await fetch(`/api/v1/system/jobs/${jobId}`);
      if (!res.ok) {
        throw new Error('Failed to fetch job details');
      }

      const data = (await res.json()) as BackgroundJobResponse;
      selectedJob.set(data.job);
      showJobDialog.set(true);
    } catch (err) {
      reportJobActionFailure(err, 'Failed to fetch job details');
    } finally {
      jobActionLoading.set(null);
    }
  };

  const pauseJob = async (jobId: string) => {
    try {
      jobActionLoading.set(jobId);
      error.set(null);

      const res = await fetch(`/api/v1/system/jobs/${jobId}?action=pause`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(errorSentence(data) ?? 'Failed to pause job');
      }

      await mutateQueue();
    } catch (err) {
      reportJobActionFailure(err, 'Failed to pause job');
    } finally {
      jobActionLoading.set(null);
    }
  };

  const resumeJob = async (jobId: string) => {
    try {
      jobActionLoading.set(jobId);
      error.set(null);

      const res = await fetch(`/api/v1/system/jobs/${jobId}?action=resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(errorSentence(data) ?? 'Failed to resume job');
      }

      await mutateQueue();
    } catch (err) {
      reportJobActionFailure(err, 'Failed to resume job');
    } finally {
      jobActionLoading.set(null);
    }
  };

  const deleteJob = async (jobId: string) => {
    // Deleting a job cannot be undone, so it asks first (#327), from the row
    // and from the details dialog alike.
    const confirmed = await dialogs.confirm({
      body: 'Strike this errand from the queue? Once struck, it cannot be restored.',
      confirmLabel: 'Delete task',
      tone: 'danger',
    });
    if (!confirmed) return;

    try {
      jobActionLoading.set(jobId);
      error.set(null);

      const res = await fetch(`/api/v1/system/jobs/${jobId}`, {
        method: 'DELETE',
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(errorSentence(data) ?? 'Failed to delete job');
      }

      // Close the dialog if the deleted job is the one it shows.
      if (selectedJob()?.id === jobId) {
        showJobDialog.set(false);
        selectedJob.set(null);
      }

      await mutateQueue();
    } catch (err) {
      reportJobActionFailure(err, 'Failed to delete job');
    } finally {
      jobActionLoading.set(null);
    }
  };

  return {
    data: computed(() => query.data() ?? null),
    loading: computed(() => query.isLoading()),
    error: error.asReadonly(),
    autoRefresh,
    controlLoading: controlLoading.asReadonly(),
    selectedJob,
    jobActionLoading: jobActionLoading.asReadonly(),
    showJobDialog,
    fetchQueueStatus,
    controlQueue,
    saveConcurrency,
    viewJob,
    pauseJob,
    resumeJob,
    deleteJob,
  };
}
