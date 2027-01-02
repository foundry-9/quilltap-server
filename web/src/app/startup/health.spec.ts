import { TestBed } from '@angular/core/testing';

import { jsonResponse, routedFetch } from '../testing/query-harness';
import { injectHealth } from './health';

const BLOCK = { currentVersion: '5.0.0', highestVersion: '5.1.0' };

describe('injectHealth', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks /api/health once and reports nothing stopped when the server is well', async () => {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/health': { status: 'ok' } });
    vi.stubGlobal('fetch', fetchImpl);

    const health = TestBed.runInInjectionContext(() => injectHealth());

    await vi.waitFor(() => {
      expect(requests).toHaveLength(1);
      expect(health()).toEqual({ lockConflict: null, versionBlock: null, fileProblem: null });
    });
  });

  it('reports what a 409 says stopped start-up, polls every five seconds, and clears when it resolves', async () => {
    vi.useFakeTimers();
    let blocked = true;
    const { fetchImpl, requests } = routedFetch({
      'GET /api/health': () => (blocked ? jsonResponse({ versionBlock: BLOCK }, 409) : { status: 'ok' }),
    });
    vi.stubGlobal('fetch', fetchImpl);

    const health = TestBed.runInInjectionContext(() => injectHealth());
    await vi.advanceTimersByTimeAsync(0);
    expect(health()).toEqual({ lockConflict: null, versionBlock: BLOCK, fileProblem: null });
    expect(requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(2);
    expect(health().versionBlock).toEqual(BLOCK);

    blocked = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(health()).toEqual({ lockConflict: null, versionBlock: null, fileProblem: null });
  });

  it('stops listening when its injector goes', async () => {
    vi.useFakeTimers();
    const { fetchImpl, requests } = routedFetch({
      'GET /api/health': () => jsonResponse({ versionBlock: BLOCK }, 409),
    });
    vi.stubGlobal('fetch', fetchImpl);

    TestBed.runInInjectionContext(() => injectHealth());
    await vi.advanceTimersByTimeAsync(0);
    const asked = requests.length;

    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(20000);
    expect(requests).toHaveLength(asked);
  });
});
