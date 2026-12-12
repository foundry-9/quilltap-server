/**
 * The job child's start-up phases: open the databases, then load plugins.
 *
 * `initializeChildRuntime` (`lib/background-jobs/child/child-startup.ts`)
 * runs them with `runStartupPhases(…, 'job-child', …)` and its own logger.
 * Each has its own catch, logged at error, so a database failure still lets
 * the plugin load proceed. Types only: the child's bundle reaches this module.
 *
 * @module startup/phases/child
 */

import type { StartupPhase } from './types';

/** The two start-up steps, injected so the order can be tested. */
export interface ChildRuntimeSteps {
  /** Connect the database backend (main, mount index, LLM logs). */
  initDatabase: () => Promise<unknown>;
  /** Load the plugin/provider registry. */
  initPlugins: () => Promise<unknown>;
}

const JOB_CHILD = ['job-child'] as const;

/** The child's phases, in run order, over the given steps. */
export function createChildStartupPhases(steps: ChildRuntimeSteps): readonly StartupPhase[] {
  return [
    {
      id: 'connect-databases',
      roles: JOB_CHILD,
      onError: {
        level: 'error',
        message: 'Failed to connect the database backend in child; jobs needing it will fail',
      },
      async run(ctx) {
        await steps.initDatabase();
        ctx.logger?.info('Database backend connected in child');
      },
    },
    {
      id: 'load-plugins',
      roles: JOB_CHILD,
      needs: ['connect-databases'],
      onError: {
        level: 'error',
        message: 'Failed to initialize plugin registry in child; LLM/embedding handlers will fail until restart',
      },
      async run() {
        await steps.initPlugins();
      },
    },
  ];
}
