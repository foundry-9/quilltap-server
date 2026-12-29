/**
 * The handlers that run in the server process (`runsIn: 'server'`), started by
 * `../host/server-runner.ts`. No type runs there yet.
 *
 * What such a handler can count on, and what it owes the server's one thread:
 * docs/developer/rules/data-and-jobs.md, "Background jobs".
 *
 * @module lib/background-jobs/handlers/server-handlers
 */

import type { BackgroundJobType } from '@/lib/schemas/types';
import { handlerFrom, type HandlersFor, type JobHandler } from './registry';

const handlers: HandlersFor<'server'> = {};

/** The handler of a type that runs in the server. */
export function getServerHandler(type: BackgroundJobType): JobHandler {
  return handlerFrom(handlers, type);
}
