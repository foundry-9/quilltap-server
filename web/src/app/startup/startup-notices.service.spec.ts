import { TestBed } from '@angular/core/testing';

import { jsonResponse, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { StartupNotices } from './startup-notices.service';

const INIT = 'POST /api/v1/system/plugins?action=initialize';
const UPGRADES = 'GET /api/v1/system/plugins?action=upgrades';
const UPGRADES_SHOWN = 'POST /api/v1/system/plugins?action=mark-upgrades-notified';
const WARNINGS = 'GET /api/v1/system/migration-warnings';
const WARNINGS_SHOWN = 'POST /api/v1/system/migration-warnings';

const INITIALISED = { success: true, result: { stats: { enabled: 2, disabled: 0, errors: 0 } } };
const NO_UPDATES = { success: true, ready: true, pending: false, notify: false, check: null };
const NO_WARNINGS = { success: true, ready: true, warnings: [] };

function updates(count: number) {
  const available = Array.from({ length: count }, (_, index) => ({
    packageName: `qtap-plugin-spec-${index}`,
    currentVersion: '1.0.0',
    latestVersion: '1.1.0',
    isNonBreaking: true,
  }));
  return {
    success: true,
    ready: true,
    pending: false,
    notify: true,
    check: { checkedAt: '2026-01-02T03:04:05.000Z', available, needsNewerQuilltap: [] },
  };
}

/**
 * The plugin-initialise request is guarded once per page by
 * `lib/ui/startup/plugin-initializer.ts`, a module-level flag: only the first
 * `start()` of this file sends it. The first spec below is that one.
 */
describe('StartupNotices', () => {
  function start(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(
      Object.assign(
        {
          [INIT]: INITIALISED,
          [UPGRADES]: NO_UPDATES,
          [UPGRADES_SHOWN]: { success: true },
          [WARNINGS]: NO_WARNINGS,
          [WARNINGS_SHOWN]: { success: true },
        } as Record<string, RouteAnswer>,
        routes,
      ),
    );
    vi.stubGlobal('fetch', fetchImpl);
    const notices = TestBed.inject(StartupNotices);
    const toasts = TestBed.inject(ToastService);
    notices.start();
    const asked = (route: string) => requests.filter((request) => `${request.method} ${request.url}` === route).length;
    const shown = () => toasts.toasts().map((toast) => [toast.type, toast.message, toast.duration]);
    return { notices, requests, asked, shown };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    // Let anything still waiting run out against the stub before it goes.
    await vi.advanceTimersByTimeAsync(200_000);
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks the server to initialise its plugins, once however often it is started', async () => {
    const { notices, requests, asked } = start({});
    notices.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(asked(INIT)).toBe(1);
    const init = requests.find((request) => request.method === 'POST');
    expect(init?.url).toBe('/api/v1/system/plugins?action=initialize');

    // A second service on the same page does not ask again.
    TestBed.resetTestingModule();
    TestBed.inject(StartupNotices).start();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked(INIT)).toBe(1);
  });

  it('reads the update check a second in and the migration warnings two seconds in, and shows nothing when there is nothing', async () => {
    const { asked, shown } = start({});

    await vi.advanceTimersByTimeAsync(999);
    expect(asked(UPGRADES)).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked(UPGRADES)).toBe(1);
    expect(asked(WARNINGS)).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked(WARNINGS)).toBe(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(shown()).toEqual([]);
    expect(asked(UPGRADES_SHOWN)).toBe(0);
    expect(asked(WARNINGS_SHOWN)).toBe(0);
    expect(asked(UPGRADES)).toBe(1);
  });

  it('says in one toast that plugin updates are waiting, then marks the notice shown', async () => {
    const { asked, shown } = start({ [UPGRADES]: updates(3) });

    await vi.advanceTimersByTimeAsync(1000);

    expect(shown()).toEqual([
      [
        'info',
        '3 plugin updates have arrived by the evening post. Settings › Plugins › Upgrades, at your leisure.',
        8000,
      ],
    ]);
    expect(asked(UPGRADES_SHOWN)).toBe(1);
  });

  it('words a single update in the singular', async () => {
    const { shown } = start({ [UPGRADES]: updates(1) });

    await vi.advanceTimersByTimeAsync(1000);

    expect(shown()[0]?.[1]).toBe(
      'A plugin update has arrived by the evening post. Settings › Plugins › Upgrades, at your leisure.',
    );
  });

  it('looks again every fifteen seconds while the server’s own check is still running', async () => {
    let answer: RouteAnswer = { success: true, ready: true, pending: true, notify: false, check: null };
    const { asked, shown } = start({ [UPGRADES]: () => answer });

    await vi.advanceTimersByTimeAsync(1000);
    expect(asked(UPGRADES)).toBe(1);
    expect(shown()).toEqual([]);

    // Each look waits the notifier's own second after the fifteen.
    await vi.advanceTimersByTimeAsync(16_000);
    expect(asked(UPGRADES)).toBe(2);
    expect(asked(UPGRADES_SHOWN)).toBe(0);

    answer = updates(2);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(asked(UPGRADES)).toBe(3);
    expect(shown().map((toast) => toast[1])).toEqual([
      '2 plugin updates have arrived by the evening post. Settings › Plugins › Upgrades, at your leisure.',
    ]);
    expect(asked(UPGRADES_SHOWN)).toBe(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked(UPGRADES)).toBe(3);
  });

  it('gives up looking after eight further reads', async () => {
    const { asked } = start({ [UPGRADES]: { success: true, ready: false, pending: false, notify: false, check: null } });

    await vi.advanceTimersByTimeAsync(1000 + 16_000 * 20);

    expect(asked(UPGRADES)).toBe(9);
  });

  it('shows nothing when the update check is refused or reports a failure', async () => {
    const refused = start({ [UPGRADES]: jsonResponse({ error: 'Not ready' }, 503) });
    await vi.advanceTimersByTimeAsync(1000);
    expect(refused.shown()).toEqual([]);
    expect(refused.asked(UPGRADES_SHOWN)).toBe(0);

    await vi.advanceTimersByTimeAsync(200_000);
    TestBed.resetTestingModule();
    const failed = start({ [UPGRADES]: { success: false, error: 'The registry is out', ready: true, pending: false } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(failed.shown()).toEqual([]);
    expect(failed.asked(UPGRADES_SHOWN)).toBe(0);
    expect(failed.asked(UPGRADES)).toBe(1);
  });

  it('shows each migration warning in turn, three seconds apart, then marks them shown', async () => {
    const { asked, shown } = start({
      [WARNINGS]: {
        success: true,
        ready: true,
        warnings: ['Two profiles lost their keys in the move.', 'One store could not be re-indexed.'],
      },
    });

    await vi.advanceTimersByTimeAsync(2000);
    expect(shown()).toEqual([['warning', 'Two profiles lost their keys in the move.', 15000]]);
    expect(asked(WARNINGS_SHOWN)).toBe(0);

    await vi.advanceTimersByTimeAsync(2999);
    expect(shown()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown()).toEqual([
      ['warning', 'Two profiles lost their keys in the move.', 15000],
      ['warning', 'One store could not be re-indexed.', 15000],
    ]);
    expect(asked(WARNINGS_SHOWN)).toBe(1);
  });

  it('shows no migration warning while the server is not ready', async () => {
    const { asked, shown } = start({ [WARNINGS]: { success: true, ready: false, warnings: ['Too soon to say.'] } });

    await vi.advanceTimersByTimeAsync(10_000);

    expect(shown()).toEqual([]);
    expect(asked(WARNINGS_SHOWN)).toBe(0);
  });

  it('does not read twice when started again while a read is waiting', async () => {
    const { notices, asked } = start({});
    notices.start();

    await vi.advanceTimersByTimeAsync(5000);

    expect(asked(UPGRADES)).toBe(1);
    expect(asked(WARNINGS)).toBe(1);
  });
});
