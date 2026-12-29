/**
 * What the two handler registries share: `child-handlers.ts`, for the types
 * that run in the job child, and `server-handlers.ts`, for those that run in
 * the server. Each is total over the types of its process and takes no other,
 * so a handler in the wrong one does not compile.
 *
 * The server's registry is reached through {@link provideServerHandlers} and
 * not by an import, because the queue's own modules are in the job child's
 * module graph as well, and the server's handlers must not be.
 *
 * @module lib/background-jobs/handlers/registry
 */

import type { BackgroundJob, BackgroundJobType } from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import type { JobProcess, JobTypesRunIn } from '../definitions';

export type JobHandler = (job: BackgroundJob) => Promise<void>;

/** One handler for each type that runs in `R`, and none for any other. */
export type HandlersFor<R extends JobProcess> =
  & { readonly [T in JobTypesRunIn<R>]: JobHandler }
  & { readonly [T in Exclude<BackgroundJobType, JobTypesRunIn<R>>]?: never };

/** A type's handler out of one registry. Throws when the type runs in the other process. */
export function handlerFrom(
  handlers: { readonly [T in BackgroundJobType]?: JobHandler },
  type: BackgroundJobType,
): JobHandler {
  const handler = handlers[type];
  if (!handler) {
    throw new Error(`No handler registered for job type: ${type}`);
  }
  return handler;
}

/** `server-handlers.ts`, as the runner asks for it. */
export interface ServerHandlers {
  getServerHandler(type: BackgroundJobType): JobHandler;
}

const provided = processSingleton('jobs.serverHandlers', () => ({
  load: null as (() => Promise<ServerHandlers>) | null,
}));

/** Say where the server's handlers are. Called once, by `server/main.ts`; tests give their own. */
export function provideServerHandlers(load: () => Promise<ServerHandlers>): void {
  provided.load = load;
  logger.debug('Server job handlers provided', { context: 'jobs.registry.provideServerHandlers' });
}

/** The handler of a type that runs in the server. */
export async function loadServerHandler(type: BackgroundJobType): Promise<JobHandler> {
  if (!provided.load) {
    throw new Error('No job can run in this process: nothing called provideServerHandlers (server/main.ts does)');
  }
  return (await provided.load()).getServerHandler(type);
}
