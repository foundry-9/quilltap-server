/**
 * A job handler in the job child, and its writes applied by the parent, on a real
 * instance. Import it right after the mocks, before anything of the source:
 *
 *     import '../../../helpers/real-instance-mocks'
 *     import { applyJob, asPerson, runJob } from '../../../helpers/job-replay'
 *     import { startRealInstance } from '../../../helpers/real-instance'
 *
 * The handler reads the committed rows through the real repository proxy, and its
 * writes are buffered as in the child. So a test can do what somebody else does
 * before the job ends: between `runJob` and `applyJob`, or inside the handler with
 * `asPerson`. The real applier then makes the writes.
 *
 *     const { writes } = await runJob(() => read('Mail/letter.md'))
 *     await discardLetter(vaultId, 'Mail/letter.md')
 *     await applyJob(writes, { chatId, jobType: 'AUTONOMOUS_ROOM_TURN' })
 *
 * Which process a piece of work runs in follows the work and not the environment, so
 * two jobs, or a job and a person, can run at the same time. A call to the host goes to
 * the real dispatcher at once, and so does a write that travels at once. Neither asks
 * whether the job holds its claim: there is no row in the queue.
 *
 * It stands in for the runtime role and the host-RPC client, and hands the locator a
 * container that is the proxy inside a job and the real one outside.
 */

import { AsyncLocalStorage, AsyncResource } from 'node:async_hooks';

import type { BackgroundJobType } from '@/lib/schemas/job.types';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';

const jobChild = new AsyncLocalStorage<true>();
const isJobChild = (): boolean => jobChild.getStore() === true;
/** Made outside every job, so that what runs in it is no part of one. */
const outsideTheJob = new AsyncResource('person');

jest.doMock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild,
  runtimeRole: () => (isJobChild() ? 'job-child' : 'server'),
}));

jest.doMock('@/lib/background-jobs/child/host-rpc-client', () => ({
  // The arguments are not copied: a copy of a Float32Array is of another realm under Jest, and no schema takes it.
  callHost: jest.fn((method: string, ...args: unknown[]) => asPerson(async () => {
    const { dispatchHostRpcUnsafe } = jest.requireActual<typeof import('@/lib/background-jobs/host/host-rpc-dispatcher')>(
      '@/lib/background-jobs/host/host-rpc-dispatcher');
    const answer = await dispatchHostRpcUnsafe({ type: 'host-rpc', requestId: 'job-replay', method, args } as never);
    if (!answer.ok) throw new Error(answer.error?.message);
    return answer.result;
  })),
}));

/** What the job's row would say. */
export interface ReplayedJob {
  jobId?: string;
  jobType?: BackgroundJobType;
  /** The chat that is told of what was not saved. */
  chatId?: string;
}

/** Run `act` in the server, outside the job it is called from: a person, or another job's commit. */
export function asPerson<T>(act: () => Promise<T>): Promise<T> {
  return outsideTheJob.runInAsyncScope(act);
}

let switched = false;

/**
 * Give the locator, which keeps one container, one whose every repository is the proxied
 * one inside a job. At the first job, and not when this file loads: the source must see
 * the stand-in above when it is loaded.
 */
async function switchRepositories(): Promise<void> {
  if (switched) return;
  await import('@/lib/repositories/factory');
  const { getRepositories } = await import('@/lib/database/repositories');
  const { getChildRepositoriesProxy } = await import('@/lib/background-jobs/child/child-repositories-proxy');
  // By this path it is the real module; Jest maps `@/lib/repositories/locator` to the factory.
  const locator = await import('../../lib/repositories/locator');
  const container = () => new Proxy({} as ReturnType<typeof getRepositories>, {
    get: (_none, key) => Reflect.get(isJobChild() ? getChildRepositoriesProxy() : getRepositories(), key),
  });
  locator.provideRepositoryBuilder(container);
  locator.provideChildRepositories(container);
  locator._resetCachedRepositoriesForTesting();
  switched = true;
}

/** Run `handler` in the job child. Answers its result and its buffered writes, none of them made yet. */
export async function runJob<T>(handler: () => Promise<T>, { jobId = 'job-1', jobType }: ReplayedJob = {}): Promise<{ result: T; writes: ChildWritePayload[] }> {
  await switchRepositories();
  const { flushPendingWrites, runWithJobScope } = await import('@/lib/background-jobs/child/child-repositories-proxy');
  const { applyAlwaysWrite } = await import('@/lib/background-jobs/host/job-dispatcher');
  const sent: Promise<void>[] = [];
  const run = await jobChild.run(true, () => runWithJobScope(
    jobId,
    async () => ({ result: await handler(), writes: flushPendingWrites() }),
    jobType,
    (write) => { sent.push(asPerson(() => applyAlwaysWrite({ type: 'always-write', jobId, write: structuredClone(write) }))); },
  ));
  await Promise.all(sent);
  return run;
}

/** Apply a job's writes as the parent does when it has ended, in their form on the far side of the IPC channel. */
export async function applyJob(writes: ChildWritePayload[], { jobId = 'job-1', jobType, chatId }: ReplayedJob = {}): Promise<void> {
  const { applyWritesUnsafe, settlePostCommitWork } = await import('@/lib/background-jobs/host/job-dispatcher');
  await applyWritesUnsafe(jobId, structuredClone(writes), jobType, chatId);
  await settlePostCommitWork();
}
