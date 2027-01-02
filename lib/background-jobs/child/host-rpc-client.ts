/**
 * Child-side host-RPC client.
 *
 * The forked job-runner child has a readonly SQLCipher connection, so any
 * operation that needs an RW write (notably `FileStorageManager.uploadFile`,
 * which routes through `writeProjectFileToMountStore` and writes blob/mirror
 * rows synchronously) must be performed on the host. This module ships a
 * `callHost(method, args)` helper that:
 *
 *   1. allocates a UUID `requestId`,
 *   2. posts a `host-rpc` IPC message to the parent, naming the job that asks,
 *   3. parks a Promise in the `pending` map keyed by the requestId, and
 *   4. resolves or rejects when the matching `host-rpc-response` arrives.
 *
 * The parent refuses a job that no longer holds its row, and the call rejects
 * with `JobNoLongerClaimedError`. A call made outside a job has nobody to be
 * made for, and is not sent.
 *
 * A call has no time limit: some are long by nature (the rewrite of every
 * stored vector), and giving up on one would not stop the parent's work. One
 * that waits for a minute is logged as a warning with its method, and again
 * when the answer comes.
 *
 * Pending requests do not need to be cleared on disconnect because the
 * child exits when its IPC channel drops — the whole process and its
 * pending Promises die together.
 */

import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import type {
  ChildHostRpcRequestMessage,
  ParentHostRpcResponseMessage,
} from '../ipc-types';
import { hasParentChannel } from '@/lib/process/runtime';
import { currentJobClaim, JobNoLongerClaimedError } from '../job-claim';
import { DatabaseUnavailableError } from '@/lib/database/repository-errors';
import { ReachesElsewhereError, StoreShutError } from '@/lib/mount-index/file-op-error';

const log = logger.child({ module: 'jobs:child:host-rpc' });

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  /** Stops the clock of the call; tells of the answer when the wait was told of. */
  answered: (ok: boolean) => void;
}

/** How long a call waits before the log says so. */
const SLOW_CALL_MS = 60_000;

/** Start the clock of a call, for {@link PendingRequest.answered}. */
function watchWait(msg: ChildHostRpcRequestMessage): PendingRequest['answered'] {
  const startedAt = performance.now();
  let toldOf = false;
  const told = () => ({
    method: msg.method,
    requestId: msg.requestId,
    ...msg.claim,
    waitedMs: Math.round(performance.now() - startedAt),
  });
  const timer = setTimeout(() => {
    toldOf = true;
    log.warn('Host RPC has no answer yet; still waiting', told());
  }, SLOW_CALL_MS);
  timer.unref();
  return (ok) => {
    clearTimeout(timer);
    if (toldOf) log.warn('Host RPC was answered after a long wait', { ...told(), ok });
  };
}

const pending = new Map<string, PendingRequest>();

export function callHost<T = unknown>(
  method: ChildHostRpcRequestMessage['method'],
  ...args: unknown[]
): Promise<T> {
  if (!hasParentChannel()) {
    return Promise.reject(
      new Error('Host RPC unavailable: child has no IPC channel'),
    );
  }
  const claim = currentJobClaim();
  if (!claim) {
    return Promise.reject(new Error(`Host RPC "${method}" was asked for outside a job`));
  }
  return new Promise<T>((resolve, reject) => {
    const requestId = randomUUID();
    const msg: ChildHostRpcRequestMessage = {
      type: 'host-rpc',
      requestId,
      claim,
      method,
      args,
    };
    const answered = watchWait(msg);
    pending.set(requestId, {
      resolve: resolve as (v: unknown) => void,
      reject,
      answered,
    });
    log.debug('Host RPC: asking the parent', { method, requestId, ...claim });
    try {
      process.send!(msg);
    } catch (err) {
      pending.delete(requestId);
      answered(false);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function handleHostRpcResponse(msg: ParentHostRpcResponseMessage): void {
  const entry = pending.get(msg.requestId);
  if (!entry) {
    log.warn('host-rpc response for unknown requestId', {
      requestId: msg.requestId,
    });
    return;
  }
  pending.delete(msg.requestId);
  entry.answered(msg.ok);
  if (msg.ok) {
    entry.resolve(msg.result);
    return;
  }
  const message = msg.error?.message ?? 'Host RPC failed';
  const err = reviveError(msg.error, message);
  if (msg.error?.stack) {
    (err as Error & { stack?: string }).stack = msg.error.stack;
  }
  entry.reject(err);
}

/** An error of the parent's as the child's code tells them apart; any other is a plain one. */
function reviveError(sent: ParentHostRpcResponseMessage['error'], message: string): Error {
  // A read that failed there is one here, so `isReadFailure` and `readOr` know it.
  if (sent?.code === 'DATABASE_UNAVAILABLE') return new DatabaseUnavailableError(message);
  if (sent?.code === 'READ_FAILED') {
    return Object.assign(new Error(message), { name: sent.name ?? 'RepositoryReadError', code: sent.code, unreadable: true });
  }
  switch (sent?.name) {
    case JobNoLongerClaimedError.NAME: return new JobNoLongerClaimedError(message);
    // Kept, so that a tool tells the refusal without the store's name.
    case StoreShutError.NAME: return new StoreShutError(message);
    case ReachesElsewhereError.NAME: return new ReachesElsewhereError(message, 'CONFLICT');
    default: return new Error(message);
  }
}
