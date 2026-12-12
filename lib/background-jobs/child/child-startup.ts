/**
 * The job child's start-up sequence: open the databases, then load plugins.
 *
 * The child connects its database backend lazily, and connecting the backend
 * is also what opens the dedicated mount-index and LLM-logs databases. Their
 * repositories never trigger that connect themselves — they read a
 * process-global handle (`requireMountIndexDb`) that is null until something
 * else has initialized the backend. A job whose first database touch was a
 * mount-index read (an EMBEDDING_GENERATE for a document chunk, queued by the
 * boot-time store rescan) therefore found "Mount index database not
 * initialized" and marked the chunk FAILED, about 200 ms before the plugin
 * load happened to open the backend on its own.
 *
 * `initializeChildRuntime` runs both steps in order through the start-up
 * phase runner, each with its own error-level catch, so a database failure
 * still lets the plugin load proceed (and is logged here; handlers then fail
 * as they would have). It is the init passed to
 * `startPluginInitialization`, so every job waits for the whole sequence via
 * `whenPluginsReady`.
 *
 * @module background-jobs/child/child-startup
 */

import { logger } from '@/lib/logger';
import { createChildStartupPhases, type ChildRuntimeSteps } from '@/lib/startup/phases/child';
import { createStartupContext, runStartupPhases } from '@/lib/startup/phases/runner';

export type { ChildRuntimeSteps } from '@/lib/startup/phases/child';

const log = logger.child({ module: 'jobs:child:startup' });

/**
 * Open the databases, then load the plugins: the child's two start-up phases
 * (`connect-databases`, `load-plugins`, `lib/startup/phases/child.ts`)
 * through the phase runner. Never rejects: each step's failure is logged at
 * error and the next step still runs.
 */
export async function initializeChildRuntime(steps: ChildRuntimeSteps): Promise<void> {
  await runStartupPhases(
    createChildStartupPhases(steps),
    'job-child',
    createStartupContext({ logger: log }),
  );
}
