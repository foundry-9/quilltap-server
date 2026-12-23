import { computed, inject, signal, type Signal } from '@angular/core';
import { hashKey, injectQuery, QueryClient, type QueryKey } from '@tanstack/angular-query';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { withArchivedParam } from '@/lib/ui/scenario/archived-query';
import {
  archivedScenarioInput,
  defaultScenarioInput,
  scenarioItemUrl,
  type Scenario,
  type ScenarioCreateInput,
  type ScenarioListResponse,
  type ScenarioMutateResponse,
  type ScenarioPathResult,
  type ScenarioUpdateInput,
  type ScenarioWriteResult,
} from '@/lib/ui/scenario/scenario-file';

import { readReactive, type Reactive } from '../../data/reactive';

/** One scenarios shelf, read and written: what `qt-scenarios-manager` is given. */
export interface ScenarioMutator {
  readonly scenarios: Signal<Scenario[]>;
  readonly warnings: Signal<string[]>;
  /** Only the first read shows it: a re-read keeps the current list on screen. */
  readonly loading: Signal<boolean>;
  readonly error: Signal<string | null>;
  /**
   * "Show archived". Flipping it reads the list again with
   * `?includeArchived=true` rather than filtering `scenarios` here: the server
   * is the single source of truth for what is hidden.
   */
  readonly showArchived: Signal<boolean>;
  setShowArchived(next: boolean): void;
  refresh(): Promise<void>;
  createScenario(input: ScenarioCreateInput): Promise<ScenarioPathResult>;
  updateScenario(scenarioPath: string, input: ScenarioUpdateInput): Promise<ScenarioWriteResult>;
  renameScenario(scenarioPath: string, newFilename: string): Promise<ScenarioPathResult>;
  deleteScenario(scenarioPath: string): Promise<ScenarioWriteResult>;
  setDefaultScenario(scenarioPath: string): Promise<ScenarioWriteResult>;
  /** Archive or restore one scenario. An archived one can never be the default. */
  setScenarioArchived(scenarioPath: string, archived: boolean): Promise<ScenarioWriteResult>;
}

const NO_SCENARIOS: Scenario[] = [];
const NO_WARNINGS: string[] = [];
const NOT_LISTED = { ok: false, error: 'Scenario not found in current list' } as const;

/** The sentence for a write that came to nothing. */
function refusal(err: unknown, verb: string): { ok: false; error: string } {
  if (err instanceof ApiFetchError) {
    return { ok: false, error: errorSentence(err.info) ?? `Failed to ${verb} (${err.status})` };
  }
  return { ok: false, error: getErrorMessage(err) };
}

/**
 * Reads and changes the `Scenarios/*.md` files under one collection route: the
 * port of `useScenarioMutator` (`components/scenarios/use-scenario-mutator.ts`),
 * which General's page, a project's card and a group's card share.
 *
 * `basePath` is the scope's collection route. `listKey` is the scope's list
 * key, when the pickers read the same list under one
 * (`queryKeys.scenarios.general`, or `queryKeys.scenarios.project` for one
 * project); without it the list is cached under
 * `queryKeys.scenarios.store(basePath)`. Call it in an injection context.
 *
 * @example
 * readonly shelf = injectScenarioMutator(() => `/api/v1/groups/${this.groupId()}/scenarios`);
 */
export function injectScenarioMutator(
  basePath: Reactive<string>,
  listKey?: (includeArchived: boolean) => QueryKey,
): ScenarioMutator {
  const queryClient = inject(QueryClient);
  const showArchived = signal(false);

  const key = computed<QueryKey>(() =>
    listKey ? listKey(showArchived()) : queryKeys.scenarios.store(readReactive(basePath), showArchived()),
  );
  const collectionUrl = computed(() => withArchivedParam(readReactive(basePath), showArchived()));

  // The server decides what is visible, so "Show archived" is a different
  // list (a different key), not a filter.
  const query = injectQuery(() => {
    const url = collectionUrl();
    return {
      queryKey: key(),
      queryFn: ({ signal: aborted }: { signal: AbortSignal }) => apiFetch<ScenarioListResponse>(url, { signal: aborted }),
    };
  });
  const scenarios = computed(() => query.data()?.scenarios ?? NO_SCENARIOS);

  const itemUrl = (scenarioPath: string, search = '') =>
    scenarioItemUrl(readReactive(basePath), scenarioPath, showArchived(), search);

  /**
   * One write. Every write answers with the freshly listed scenarios: that
   * answer is this list, and every other scenario list (the pickers' tiers,
   * the other archived view) is read again, since the same files may be in it.
   */
  const write = async (url: string, method: string, body?: unknown): Promise<ScenarioMutateResponse & { path?: string }> => {
    const own = key();
    const data = await apiFetch<ScenarioMutateResponse & { path?: string }>(url, {
      method,
      ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    queryClient.setQueryData<ScenarioListResponse>(own, (prev) => ({
      ...prev,
      scenarios: data.scenarios || [],
      warnings: data.warnings || [],
    }));
    const ownHash = hashKey(own);
    void queryClient.invalidateQueries({
      queryKey: queryKeys.scenarios.all,
      predicate: (other) => other.queryHash !== ownHash,
    });
    return data;
  };

  const updateScenario = async (scenarioPath: string, input: ScenarioUpdateInput): Promise<ScenarioWriteResult> => {
    try {
      await write(itemUrl(scenarioPath), 'PUT', input);
      return { ok: true };
    } catch (err) {
      return refusal(err, 'update');
    }
  };
  const listed = (scenarioPath: string) => scenarios().find((scenario) => scenario.path === scenarioPath);

  return {
    scenarios,
    warnings: computed(() => query.data()?.warnings ?? NO_WARNINGS),
    loading: query.isPending,
    error: computed(() => {
      const failed = query.error();
      return failed ? apiErrorMessage(failed, 'Failed to load scenarios') : null;
    }),
    showArchived: showArchived.asReadonly(),
    setShowArchived: (next) => showArchived.set(next),
    refresh: async () => {
      await query.refetch();
    },
    createScenario: async (input) => {
      try {
        const data = await write(collectionUrl(), 'POST', input);
        return { ok: true, path: data.path as string };
      } catch (err) {
        return refusal(err, 'create');
      }
    },
    updateScenario,
    renameScenario: async (scenarioPath, newFilename) => {
      try {
        const data = await write(itemUrl(scenarioPath, '?action=rename'), 'POST', { newFilename });
        return { ok: true, path: data.path as string };
      } catch (err) {
        return refusal(err, 'rename');
      }
    },
    deleteScenario: async (scenarioPath) => {
      try {
        await write(itemUrl(scenarioPath), 'DELETE');
        return { ok: true };
      } catch (err) {
        return refusal(err, 'delete');
      }
    },
    setDefaultScenario: async (scenarioPath) => {
      const current = listed(scenarioPath);
      return current ? updateScenario(scenarioPath, defaultScenarioInput(current)) : NOT_LISTED;
    },
    setScenarioArchived: async (scenarioPath, archived) => {
      const current = listed(scenarioPath);
      return current ? updateScenario(scenarioPath, archivedScenarioInput(current, archived)) : NOT_LISTED;
    },
  };
}
