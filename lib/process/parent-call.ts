/**
 * How code below the job machinery asks the server process to do something
 * from inside the job child.
 *
 * The channel itself belongs to `lib/background-jobs/child/host-rpc-client.ts`,
 * which a domain module may not import: an import only points down the layers.
 * So the child's entry point hands its caller over here, as it hands its
 * repositories to the locator (`provideChildRepositories`), and a domain
 * module calls {@link callParent}. The methods the parent answers are listed in
 * `ipc-types.ts`.
 *
 * @module lib/process/parent-call
 */

import { processSingleton } from '@/lib/utils/process-singleton';

type ParentCaller = (method: string, ...args: unknown[]) => Promise<unknown>;

const provided = processSingleton('process.parentCall.caller', () => ({ caller: null as ParentCaller | null }));

/** Called once by the job child's entry point. */
export function provideParentCaller(caller: ParentCaller | null): void {
  provided.caller = caller;
}

/** Run `method` in the parent on its live rows, at once, and hand back its answer. Rejects outside the job child. */
export async function callParent<T>(method: string, ...args: unknown[]): Promise<T> {
  if (!provided.caller) throw new Error(`Cannot ask the parent process for ${method}: no channel was provided`);
  return await provided.caller(method, ...args) as T;
}
