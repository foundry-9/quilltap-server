import { Component, signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';
import type { StartupStatus } from '@/lib/ui/startup/startup-status';

import { ThemeFallbackNotifier } from '../theme/theme-fallback-notifier';
import { ThemeService } from '../theme/theme.service';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { AutoLockService } from './auto-lock.service';
import { PageNavigator } from './page-navigator';
import { SessionService, type SessionStatus } from './session.service';
import { StartupGate, gatePageFor } from './startup-gate';
import { StartupNotices } from './startup-notices.service';

@Component({
  imports: [StartupGate],
  template: `
    <qt-startup-gate>
      <ng-template><p id="the-app">The workspace</p></ng-template>
    </qt-startup-gate>
  `,
})
class Host {}

const READY = { state: 'resolved' } as UnlockStateResponse;

function startupStatus(over: Partial<StartupStatus> = {}): StartupStatus {
  return {
    phase: 'complete',
    isReady: true,
    backgroundSettled: true,
    isLockedMode: false,
    startedAt: 1,
    readyAt: 2,
    errorMessage: null,
    currentLabel: null,
    currentRawLabel: null,
    currentSubProgress: null,
    recentEvents: [],
    ...over,
  };
}

describe('gatePageFor', () => {
  it('names the gate’s own page for each set-up and unlock address', () => {
    expect(gatePageFor('/setup')).toBe('setup');
    expect(gatePageFor('/setup/')).toBe('setup');
    expect(gatePageFor('/setup/profile')).toBe('profile');
    expect(gatePageFor('/setup/quick')).toBe('quick');
    expect(gatePageFor('/setup/providers')).toBe('providers');
    expect(gatePageFor('/unlock')).toBe('unlock');
  });

  it('sends an unknown address under /setup to the key page, which moves the visitor on', () => {
    expect(gatePageFor('/setup/elsewhere')).toBe('setup');
  });

  it('gives null for the app’s own addresses', () => {
    expect(gatePageFor('/')).toBeNull();
    expect(gatePageFor('/salon')).toBeNull();
    expect(gatePageFor('/unlock/more')).toBeNull();
  });
});

describe('StartupGate', () => {
  let queryClient: QueryClient;
  let sessionStatus: WritableSignal<SessionStatus>;
  let navigator: { path: string; pathAndSearch: string; go: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> };
  let notices: { start: ReturnType<typeof vi.fn> };

  const OPEN_ROUTES: Record<string, RouteAnswer> = {
    'GET /api/health': { status: 'ok' },
    'GET /api/v1/system/unlock': READY,
    'GET /api/v1/system/startup-status': startupStatus(),
    'GET /api/v1/characters?controlledBy=user&limit=1': { characters: [{ id: 'c1', name: 'Hester Quillfeather' }] },
  };

  function render(path: string, routes: Record<string, RouteAnswer>) {
    navigator = { path, pathAndSearch: path, go: vi.fn(), reload: vi.fn() };
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient, [
      { provide: PageNavigator, useValue: navigator },
      { provide: SessionService, useValue: { status: sessionStatus, data: signal(null), locked: signal(false) } },
      { provide: ThemeService, useValue: {} },
      { provide: ThemeFallbackNotifier, useValue: {} },
      { provide: AutoLockService, useValue: {} },
      { provide: StartupNotices, useValue: notices },
    ]);
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, requests };
  }

  async function shows(fixture: ComponentFixture<Host>, check: () => void): Promise<void> {
    await vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
    sessionStatus = signal<SessionStatus>('authenticated');
    notices = { start: vi.fn() };
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  describe('open', () => {
    it('shows the app once the session has answered and start-up has settled', async () => {
      const { fixture, element } = render('/', OPEN_ROUTES);

      await shows(fixture, () => expect(element.querySelector('#the-app')?.textContent).toBe('The workspace'));
      expect(element.querySelector('qt-startup-progress')).toBeNull();
      expect(navigator.reload).not.toHaveBeenCalled();
      expect(navigator.go).not.toHaveBeenCalled();
    });

    it('shows the app when start-up failed: the app itself says what failed', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': startupStatus({ phase: 'failed', backgroundSettled: false }),
      });

      await shows(fixture, () => expect(element.querySelector('#the-app')).not.toBeNull());
      expect(navigator.reload).not.toHaveBeenCalled();
    });

    it('shows the app to a session that answered with no user', async () => {
      sessionStatus.set('unauthenticated');
      const { fixture, element } = render('/', OPEN_ROUTES);

      await shows(fixture, () => expect(element.querySelector('#the-app')).not.toBeNull());
    });

    it('starts the page’s headless work once', () => {
      render('/', OPEN_ROUTES);

      expect(notices.start).toHaveBeenCalledTimes(1);
    });
  });

  describe('starting', () => {
    it('shows the start-up screen, and does not create the app, while the session has not answered', async () => {
      sessionStatus.set('loading');
      const { fixture, element } = render('/', OPEN_ROUTES);

      await shows(fixture, () => expect(element.textContent).toContain('At your service'));
      expect(element.querySelector('qt-startup-progress')).not.toBeNull();
      expect(element.querySelector('#the-app')).toBeNull();

      sessionStatus.set('authenticated');
      await shows(fixture, () => expect(element.querySelector('#the-app')).not.toBeNull());
      expect(element.querySelector('qt-startup-progress')).toBeNull();
    });

    it('shows the phase the server is in while start-up runs', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': startupStatus({
          phase: 'migrations',
          isReady: false,
          backgroundSettled: false,
          currentLabel: 'Re-shelving the ledgers',
        }),
      });

      await shows(fixture, () => expect(element.textContent).toContain('Bringing the records up to date'));
      expect(element.textContent).toContain('Quilltap is starting up');
      expect(element.textContent).toContain('Re-shelving the ledgers');
      expect(element.querySelector('#the-app')).toBeNull();
    });

    it('holds past `complete` until the background work settles, then reloads once behind the screen', async () => {
      let settled = false;
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': () => startupStatus({ backgroundSettled: settled }),
      });

      await shows(fixture, () => expect(element.textContent).toContain('Settling everything into place'));
      expect(element.querySelector('#the-app')).toBeNull();
      expect(navigator.reload).not.toHaveBeenCalled();

      settled = true;
      await vi.waitFor(
        () => {
          fixture.detectChanges();
          expect(navigator.reload).toHaveBeenCalledTimes(1);
        },
        { timeout: 3000 },
      );
      // The screen stays up across the reload, so the app never flashes.
      fixture.detectChanges();
      expect(element.querySelector('qt-startup-progress')).not.toBeNull();
      expect(element.querySelector('#the-app')).toBeNull();
    });

    it('shows the app when the status cannot be read at all: only an answer can hold the gate', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': jsonResponse({ error: 'Not yet' }, 503),
      });

      await shows(fixture, () => expect(element.querySelector('#the-app')).not.toBeNull());
    });
  });

  describe('once open, when the server restarts', () => {
    const UNSETTLED = { backgroundSettled: false };

    /** A status read outside the poll, as a reconnecting browser makes. */
    async function reread(fixture: ComponentFixture<Host>): Promise<void> {
      await queryClient.refetchQueries({ queryKey: queryKeys.system.startupStatus });
      // The query's signals follow its observer a task later.
      await new Promise((resolve) => setTimeout(resolve, 20));
      fixture.detectChanges();
      await fixture.whenStable();
    }

    it.each([
      ['had settled', {}],
      ['had failed', { phase: 'failed', ...UNSETTLED }],
    ])('keeps the app, and never reloads, when start-up %s', async (_name, first: Partial<StartupStatus>) => {
      let current = startupStatus(first);
      const { fixture, element, requests } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': () => current,
      });
      const statusReads = () => requests.filter((r) => r.url.endsWith('/startup-status')).length;
      await shows(fixture, () => {
        expect(element.querySelector('#the-app')).not.toBeNull();
        expect(queryClient.getQueryData(queryKeys.system.startupStatus)).toEqual(current);
      });
      await reread(fixture);
      const app = element.querySelector('#the-app');
      expect(app).not.toBeNull();

      const before = statusReads();
      for (const next of [{ phase: 'migrations', ...UNSETTLED }, UNSETTLED, {}]) {
        current = startupStatus(next);
        await reread(fixture);
        expect(element.querySelector('#the-app')).toBe(app);
        expect(element.querySelector('qt-startup-progress')).toBeNull();
      }
      expect(statusReads()).toBeGreaterThanOrEqual(before + 3);
      expect(navigator.reload).not.toHaveBeenCalled();
    });

    it('still holds when the restart comes before the app was drawn', async () => {
      let current = startupStatus();
      sessionStatus.set('loading');
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': () => current,
      });
      await shows(fixture, () => expect(element.textContent).toContain('At your service'));

      current = startupStatus(UNSETTLED);
      await reread(fixture);
      sessionStatus.set('authenticated');
      await shows(fixture, () => expect(element.textContent).toContain('Settling everything into place'));
      expect(element.querySelector('#the-app')).toBeNull();
    });

    it('still holds, then reloads, when the app was drawn before any status answered', async () => {
      let answer: () => RouteAnswer = () => jsonResponse({ error: 'Not yet' }, 503);
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/startup-status': () => answer(),
      });
      await shows(fixture, () => expect(element.querySelector('#the-app')).not.toBeNull());

      answer = () => startupStatus(UNSETTLED);
      await reread(fixture);
      await shows(fixture, () => expect(element.querySelector('#the-app')).toBeNull());

      answer = () => startupStatus();
      await reread(fixture);
      await shows(fixture, () => expect(navigator.reload).toHaveBeenCalledTimes(1));
      expect(element.querySelector('qt-startup-progress')).not.toBeNull();
    });
  });

  describe('the key', () => {
    it('sends a page with no key to set-up', async () => {
      const { fixture } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/unlock': { state: 'needs-setup' },
      });

      await shows(fixture, () => expect(navigator.go).toHaveBeenCalledWith('/setup'));
    });

    it('sends a locked instance to the unlock page', async () => {
      const { fixture } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/v1/system/unlock': { state: 'needs-passphrase' },
      });

      await shows(fixture, () => expect(navigator.go).toHaveBeenCalledWith('/unlock'));
    });
  });

  describe('the set-up and unlock pages', () => {
    const NEW_ROUTES: Record<string, RouteAnswer> = {
      'GET /api/health': { status: 'ok' },
      'GET /api/v1/system/unlock': { state: 'needs-setup' },
      'GET /api/v1/system/startup-status': startupStatus({ phase: 'locked', isReady: false, backgroundSettled: false }),
    };

    it.each([
      ['/setup', 'qt-setup-page'],
      ['/setup/profile', 'qt-profile-setup-page'],
      ['/setup/quick', 'qt-quick-setup-page'],
      ['/setup/providers', 'qt-provider-setup-page'],
      ['/unlock', 'qt-unlock-page'],
    ])('draws %s bare, whatever start-up says, and never the app', async (path, selector) => {
      sessionStatus.set('loading');
      const { fixture, element } = render(path, NEW_ROUTES);

      await shows(fixture, () => expect(element.querySelector(selector)).not.toBeNull());
      expect(element.querySelector('main.qt-app-content')?.querySelector(selector)).not.toBeNull();
      expect(element.querySelector('qt-startup-progress')).toBeNull();
      expect(element.querySelector('#the-app')).toBeNull();
      expect(navigator.reload).not.toHaveBeenCalled();
    });

    it('shows the first-run key form on a fresh instance', async () => {
      const { fixture, element } = render('/setup', NEW_ROUTES);

      await shows(fixture, () => expect(element.textContent).toContain('Welcome to Quilltap'));
    });

    it('shows the passphrase form on a locked instance', async () => {
      const { fixture, element } = render('/unlock', {
        ...NEW_ROUTES,
        'GET /api/v1/system/unlock': { state: 'needs-passphrase' },
      });

      await shows(fixture, () => expect(element.textContent).toContain('Quilltap Awaits Your Credentials'));
    });
  });

  describe('stopped', () => {
    it('covers everything when another Quilltap holds the database', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/health': jsonResponse(
          {
            status: 'unhealthy',
            lockConflict: {
              kind: 'held',
              message: 'The database is in use.',
              pid: 4242,
              hostname: 'brass-engine',
              environment: 'docker',
              startedAt: '2026-01-05T09:00:00.000Z',
              lockPath: '/data/quilltap.lock',
            },
          },
          409,
        ),
      });

      await shows(fixture, () => expect(element.textContent).toContain('Database In Use'));
      expect(element.textContent).toContain('a Docker container');
      expect(element.textContent).toContain('4242');
      expect(element.querySelector('qt-instance-lock-gate .fixed.inset-0')).not.toBeNull();
    });

    it('covers everything when this Quilltap is older than the database', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/health': jsonResponse(
          { status: 'unhealthy', versionBlock: { currentVersion: '4.9.0', highestVersion: '5.0.0' } },
          409,
        ),
      });

      await shows(fixture, () => expect(element.textContent).toContain('A Most Regrettable Anachronism'));
      expect(element.textContent).toContain('Upgrade to Quilltap v5.0.0 or newer.');
      expect(element.querySelector('qt-version-guard-gate .fixed.inset-0')).not.toBeNull();
    });

    it('covers everything when a file of the instance is missing', async () => {
      const { fixture, element } = render('/', {
        ...OPEN_ROUTES,
        'GET /api/health': jsonResponse(
          {
            status: 'file-unavailable',
            fileProblem: { file: 'mount-index', cause: 'missing', fileName: 'quilltap-mount-index.db', folder: '/srv/quilltap/data' },
          },
          409,
        ),
      });

      await shows(fixture, () => expect(element.textContent).toContain('The Archive Has Gone Missing'));
      expect(element.querySelector('qt-file-problem-gate .fixed.inset-0')).not.toBeNull();
    });

    it('bows out when the server answers again', async () => {
      const { fixture, element } = render('/', OPEN_ROUTES);

      await shows(fixture, () => {
        expect(element.querySelector('qt-instance-lock-gate')?.childElementCount).toBe(0);
        expect(element.querySelector('qt-version-guard-gate')?.childElementCount).toBe(0);
      });
    });
  });
});
