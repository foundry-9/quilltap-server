import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { StartupEvent, StartupStatus } from '@/lib/ui/startup/startup-status';

import { clearBody, mount } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { StartupProgress } from './startup-progress';

const STATUS_ROUTE = 'GET /api/v1/system/startup-status';

function status(change: Partial<StartupStatus>): StartupStatus {
  return Object.assign(
    {
      phase: 'pending',
      isReady: false,
      backgroundSettled: false,
      isLockedMode: false,
      startedAt: 1,
      readyAt: null,
      errorMessage: null,
      currentLabel: null,
      currentRawLabel: null,
      currentSubProgress: null,
      recentEvents: [],
    },
    change,
  );
}

function event(prettyLabel: string, change: Partial<StartupEvent> = {}): StartupEvent {
  return Object.assign(
    { ts: Date.now() - 30_000, phase: 'migrations', rawLabel: prettyLabel, prettyLabel, level: 'info' as const },
    change,
  );
}

describe('qt-startup-progress', () => {
  let queryClient: QueryClient;

  function render(answer: RouteAnswer) {
    const { fetchImpl, requests } = routedFetch({ [STATUS_ROUTE]: answer });
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient);
    const mounted = mount(StartupProgress);
    return { fixture: mounted.fixture, element: mounted.element, requests };
  }

  async function headlineOf(answer: StartupStatus): Promise<HTMLElement> {
    const { fixture, element, requests } = render(answer);
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    await fixture.whenStable();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(queryClient.getQueryData(queryKeys.system.startupStatus)).toBeTruthy();
    });
    fixture.detectChanges();
    return element.querySelector('h1') as HTMLElement;
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    clearBody();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('says it is starting up, with the pending headline, before the first poll answers', () => {
    const { element } = render(status({ phase: 'migrations' }));

    expect(element.textContent).toContain('Quilltap is starting up');
    const headline = element.querySelector('h1');
    expect(headline?.textContent?.trim()).toBe('Just getting our bearings');
    expect(headline?.className).toContain('text-2xl');
    expect(headline?.className).toContain('qt-text-primary');
  });

  const HEADLINES: [string, string][] = [
    ['locked', 'Awaiting your passphrase'],
    ['migrations', 'Bringing the records up to date'],
    ['seeding', 'Setting out the initial furnishings'],
    ['plugin-updates', 'Polishing the plugin brass'],
    ['plugins', 'Mustering the plugins'],
    ['file-storage', 'Reconciling the file ledger'],
    ['an-unheard-of-phase', 'Working on something'],
  ];
  for (const [phase, words] of HEADLINES) {
    it(`heads the ${phase} phase “${words}”`, async () => {
      const headline = await headlineOf(status({ phase }));
      expect(headline.textContent?.trim()).toBe(words);
    });
  }

  it('heads a completed start-up whose background work has not settled “Settling everything into place”', async () => {
    const headline = await headlineOf(status({ phase: 'complete', isReady: true, backgroundSettled: false }));
    expect(headline.textContent?.trim()).toBe('Settling everything into place');
  });

  it('heads a completed, settled start-up “At your service”', async () => {
    const headline = await headlineOf(status({ phase: 'complete', isReady: true, backgroundSettled: true }));
    expect(headline.textContent?.trim()).toBe('At your service');
  });

  it('shows the step in hand and its counts, the second count indented', async () => {
    const { fixture, element } = render(
      status({
        phase: 'file-storage',
        currentLabel: 'Counting the silver',
        currentSubProgress: [
          { current: 3, total: 4, unit: 'projects' },
          { current: 224, total: 459, unit: 'files' },
          { current: 7, total: 0, unit: 'strays' },
        ],
      }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Counting the silver');
    });
    const tiers = [...element.querySelectorAll('.flex.flex-col.gap-1.text-sm > div')];
    expect(tiers.map((tier) => tier.textContent?.trim())).toEqual(['3/4 projects', '224/459 files', '7 strays']);
    expect(tiers.map((tier) => tier.className)).toEqual(['', 'pl-4', 'pl-4']);
  });

  it('lists the last five events, newest first, each with its age and the colour of its level', async () => {
    const { fixture, element } = render(
      status({
        phase: 'plugins',
        recentEvents: [
          event('Zeroth'),
          event('First'),
          event('Second', { level: 'warn' }),
          event('Third', { level: 'error', detail: 'the cog slipped' }),
          event('Fourth'),
          event('Fifth', { ts: Date.now() }),
        ],
      }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelectorAll('li')).toHaveLength(5);
    });
    expect(element.textContent).toContain('Recently');
    const rows = [...element.querySelectorAll('li')];
    const words = rows.map((row) => row.textContent?.replace(/\s+/g, ' ').trim());
    expect(words[0]).toBe('just now Fifth');
    expect(words[1]).toMatch(/^\d+s ago Fourth$/);
    expect(words[2]).toMatch(/^\d+s ago Third — the cog slipped$/);
    expect(words[3]).toMatch(/^\d+s ago Second$/);
    expect(words[4]).toMatch(/^\d+s ago First$/);
    expect(rows.map((row) => row.className)).toEqual([
      'qt-text-secondary',
      'qt-text-secondary',
      'qt-text-danger',
      'qt-text-warning',
      'qt-text-secondary',
    ]);
  });

  it('shows a failed start-up in the danger colour with the server’s message, and not the step', async () => {
    const { fixture, element } = render(
      status({ phase: 'failed', errorMessage: 'The boiler burst in the east wing', currentLabel: 'Stoking the boiler' }),
    );

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('h1')?.textContent?.trim()).toBe('Something has gone amiss');
    });
    expect(element.querySelector('h1')?.className).toContain('qt-text-danger');
    expect(element.querySelector('h1')?.className).not.toContain('qt-text-primary');
    expect(element.querySelector('.qt-text-danger.mt-2')?.textContent?.trim()).toBe('The boiler burst in the east wing');
    expect(element.textContent).not.toContain('Stoking the boiler');
  });

  it('says “Loading…” when the first poll fails and nothing is known yet', async () => {
    const { fixture, element } = render(jsonResponse({ error: 'Not yet' }, 503));

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('.animate-pulse')?.textContent?.trim()).toBe('Loading…');
    });
    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Just getting our bearings');
  });

  it('asks without the cache and keeps asking every second', async () => {
    vi.useFakeTimers();
    try {
      const { requests } = render(status({ phase: 'migrations' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(requests).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(requests).toHaveLength(3);
    } finally {
      clearBody();
      vi.useRealTimers();
    }
  });
});
