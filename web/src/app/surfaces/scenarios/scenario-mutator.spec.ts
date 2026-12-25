import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { injectScenarioMutator, type ScenarioMutator } from './scenario-mutator';
import { scenario } from './testing';

let client: QueryClient;
let requests: ReturnType<typeof routedFetch>['requests'];

async function open(routes: Record<string, RouteAnswer>, base = '/api/v1/scenarios', keyed = true): Promise<ScenarioMutator> {
  const server = routedFetch(routes);
  requests = server.requests;
  vi.stubGlobal('fetch', server.fetchImpl);
  client = createTestQueryClient();
  configureQueryTestBed(client);
  const mutator = inContext(() => injectScenarioMutator(() => base, keyed ? queryKeys.scenarios.general : undefined));
  TestBed.tick();
  await vi.waitFor(() => expect(mutator.loading()).toBe(false));
  return mutator;
}

const TAVERN = scenario();
const LISTED = { 'GET /api/v1/scenarios': { scenarios: [TAVERN], warnings: ['Two claim the default.'] } };

afterEach(() => vi.unstubAllGlobals());

describe('injectScenarioMutator', () => {
  it('reads the shelf, and reads another list to show the archived', async () => {
    const old = scenario({ path: 'Scenarios/old.md', archived: true });
    const mutator = await open({ ...LISTED, 'GET /api/v1/scenarios?includeArchived=true': { scenarios: [TAVERN, old] } });
    expect(mutator.scenarios()).toEqual([TAVERN]);
    expect(mutator.warnings()).toEqual(['Two claim the default.']);
    expect(mutator.error()).toBeNull();
    mutator.setShowArchived(true);
    TestBed.tick();
    await vi.waitFor(() => expect(mutator.scenarios()).toHaveLength(2));
    expect(mutator.warnings()).toEqual([]);
  });

  it('keeps a shelf with no key of its own under its address', async () => {
    const mutator = await open({ 'GET /api/v1/groups/g1/scenarios': { scenarios: [TAVERN] } }, '/api/v1/groups/g1/scenarios', false);
    expect(mutator.scenarios()).toHaveLength(1);
    expect(client.getQueryData(queryKeys.scenarios.store('/api/v1/groups/g1/scenarios'))).toBeDefined();
  });

  it('says why the shelf could not be read', async () => {
    const mutator = await open({ 'GET /api/v1/scenarios': jsonResponse({}, 500) });
    expect(mutator.error()).toBe('Failed to load scenarios');
  });

  it('takes a write’s answer as the list, and has the other lists read again', async () => {
    const made = scenario({ path: 'Scenarios/pier.md', filename: 'pier', name: 'The Pier' });
    const mutator = await open({ ...LISTED, 'POST /api/v1/scenarios': { path: made.path, scenarios: [TAVERN, made], warnings: [] } });
    client.setQueryData(queryKeys.scenarios.group('c1'), { groupScenarios: [] });
    const input = { filename: 'pier', name: 'The Pier', isDefault: false, body: 'Gulls.' };
    expect(await mutator.createScenario(input)).toEqual({ ok: true, path: 'Scenarios/pier.md' });
    expect(requests.at(-1)).toMatchObject({ method: 'POST', body: input });
    expect(mutator.scenarios()).toHaveLength(2);
    expect(mutator.warnings()).toEqual([]);
    expect(client.getQueryState(queryKeys.scenarios.group('c1'))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.scenarios.general(false))?.isInvalidated).toBe(false);
  });

  it('addresses one file by its bare name, and sends the fields it already has', async () => {
    const answer = { path: 'Scenarios/inn.md', scenarios: [TAVERN], warnings: [] };
    const odd = scenario({ path: 'Scenarios/The Old Inn.md', filename: 'The Old Inn', isDefault: true, description: undefined });
    const at = '/api/v1/scenarios/The%20Old%20Inn';
    const mutator = await open({
      'GET /api/v1/scenarios': { scenarios: [odd, TAVERN] },
      [`PUT ${at}`]: { scenarios: [odd, TAVERN], warnings: [] },
      'PUT /api/v1/scenarios/tavern': { scenarios: [odd, TAVERN], warnings: [] },
      [`POST ${at}?action=rename`]: answer,
      'DELETE /api/v1/scenarios/tavern': answer,
    });
    await mutator.setScenarioArchived(odd.path, true);
    // An archived scenario cannot stay the default.
    expect(requests.at(-1)?.body).toEqual({ name: 'The Tavern', isDefault: false, archived: true, body: 'Once upon a time.' });
    await mutator.setDefaultScenario(TAVERN.path);
    expect(requests.at(-1)?.body).toEqual({
      name: 'The Tavern',
      description: 'A cozy inn at the crossroads.',
      isDefault: true,
      body: 'Once upon a time.',
    });
    expect(await mutator.renameScenario(odd.path, 'inn')).toEqual({ ok: true, path: 'Scenarios/inn.md' });
    expect(requests.at(-1)?.body).toEqual({ newFilename: 'inn' });
    expect(await mutator.deleteScenario(TAVERN.path)).toEqual({ ok: true });
    expect(await mutator.setDefaultScenario('Scenarios/gone.md')).toEqual({ ok: false, error: 'Scenario not found in current list' });
  });

  it('answers a refusal with the server’s sentence, else with what failed', async () => {
    const mutator = await open({
      ...LISTED,
      'POST /api/v1/scenarios': jsonResponse({ error: 'That name is taken.' }, 400),
      'PUT /api/v1/scenarios/tavern': new Response('', { status: 502 }),
    });
    const input = { filename: 'x', body: 'x' };
    expect(await mutator.createScenario(input)).toEqual({ ok: false, error: 'That name is taken.' });
    expect(await mutator.updateScenario(TAVERN.path, { body: 'x' })).toEqual({ ok: false, error: 'Failed to update (502)' });
    vi.stubGlobal('fetch', () => Promise.reject(new Error('The line is down')));
    expect(await mutator.deleteScenario(TAVERN.path)).toEqual({ ok: false, error: 'The line is down' });
    expect(mutator.scenarios()).toEqual([TAVERN]);
  });
});
