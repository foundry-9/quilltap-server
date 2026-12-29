/**
 * An async context that nobody's work is in.
 *
 * Whatever a function starts inherits every `AsyncLocalStorage` scope the
 * function runs in: the stop signal of a reply, an autonomous run's id, a dry
 * scope, a turn on a database connection. Work that somebody else happens to
 * start, such as a job that an enqueue wakes the queue for, must have none of
 * them.
 *
 * The context is the one this module was first evaluated in. `server/main.ts`
 * imports it before it answers anything, so in the server that is the bare one.
 * A module that is first loaded from inside a request would have that
 * request's, which is why nothing takes a snapshot of its own later on.
 *
 * Server-only (`node:async_hooks`).
 *
 * @module process/clean-context
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { processSingleton } from '@/lib/utils/process-singleton'

/** Run `work`, and everything it starts, in no scope of the caller's. */
export const runInCleanContext = processSingleton<<R>(work: () => R) => R>(
  'process.cleanContext',
  () => AsyncLocalStorage.snapshot(),
)
