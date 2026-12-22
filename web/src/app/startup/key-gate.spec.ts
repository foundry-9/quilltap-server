import type { QueryClient } from '@tanstack/angular-query';


import { byText, clearBody, mount } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { KEY_GATE_RETRY_MS, KeyGate } from './key-gate';
import { PageNavigator } from './page-navigator';

const UNLOCK = 'GET /api/v1/system/unlock';
const USER_CHARACTERS = 'GET /api/v1/characters?controlledBy=user&limit=1';
const SOMEBODY = { characters: [{ id: 'c1', name: 'Ottoline Brasswick' }] };

describe('qt-key-gate', () => {
  let queryClient: QueryClient;
  const go = vi.fn();

  function render(path: string, routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient);
    const mounted = mount(KeyGate, [
      { provide: PageNavigator, useValue: { path, pathAndSearch: path, go, reload: vi.fn() } },
    ]);
    return { fixture: mounted.fixture, element: mounted.element, requests };
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
    go.mockClear();
  });

  afterEach(() => {
    clearBody();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('sends the page to /setup when there is no key yet', async () => {
    const { requests } = render('/', { [UNLOCK]: { state: 'needs-setup' } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup'));
    expect(go).toHaveBeenCalledTimes(1);
    expect(requests.map((request) => request.url)).toEqual(['/api/v1/system/unlock']);
  });

  it('sends the page to /unlock when the key waits for its passphrase', async () => {
    const { requests } = render('/salon', { [UNLOCK]: { state: 'needs-passphrase' } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/unlock'));
    expect(go).toHaveBeenCalledTimes(1);
    expect(requests.map((request) => request.url)).toEqual(['/api/v1/system/unlock']);
  });

  it('sends the page to /setup/profile when the key is in hand but nobody speaks for the user', async () => {
    render('/', { [UNLOCK]: { state: 'resolved' }, [USER_CHARACTERS]: { characters: [] } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup/profile'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('leaves the page alone when the key is in hand and the user has a character', async () => {
    const { fixture, element, requests } = render('/', { [UNLOCK]: { state: 'resolved' }, [USER_CHARACTERS]: SOMEBODY });

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(go).not.toHaveBeenCalled();
    expect(element.textContent?.trim()).toBe('');
  });

  it('does not block the app when the character check is refused', async () => {
    const { fixture, requests } = render('/', {
      [UNLOCK]: { state: 'resolved' },
      [USER_CHARACTERS]: jsonResponse({ error: 'The roster is mislaid' }, 500),
    });

    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await fixture.whenStable();
    expect(go).not.toHaveBeenCalled();
  });

  it('offers to store a key held only in the environment, and the banner can be dismissed', async () => {
    const { fixture, element } = render('/', { [UNLOCK]: { state: 'needs-vault-storage' }, [USER_CHARACTERS]: SOMEBODY });

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('.qt-alert-info')).not.toBeNull();
    });
    const banner = element.querySelector('.qt-alert-info') as HTMLElement;
    expect(banner.querySelector('span')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Your encryption key is not yet stored in a .dbkey file. Set it up now for easier restarts.',
    );
    const link = banner.querySelector('a');
    expect(link?.getAttribute('href')).toBe('/setup');
    expect(link?.textContent).toBe('Set it up now');
    expect(go).not.toHaveBeenCalled();

    const dismiss = byText('Dismiss', element);
    expect(dismiss.getAttribute('aria-label')).toBe('Dismiss');
    dismiss.click();
    fixture.detectChanges();
    expect(element.querySelector('.qt-alert-info')).toBeNull();
  });

  it('asks again two seconds after a refusal, until the server says', async () => {
    vi.useFakeTimers();
    let ready = false;
    const { requests } = render('/', {
      [UNLOCK]: () => (ready ? { state: 'needs-setup' } : jsonResponse({ error: 'Not yet' }, 503)),
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);
    expect(go).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(KEY_GATE_RETRY_MS - 1);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests).toHaveLength(2);

    ready = true;
    await vi.advanceTimersByTimeAsync(KEY_GATE_RETRY_MS);
    expect(requests).toHaveLength(3);
    expect(go).toHaveBeenCalledWith('/setup');
  });

  it('stops asking once the gate is gone', async () => {
    vi.useFakeTimers();
    const { requests } = render('/', { [UNLOCK]: jsonResponse({ error: 'Not yet' }, 503) });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);

    clearBody();
    await vi.advanceTimersByTimeAsync(KEY_GATE_RETRY_MS * 3);
    expect(requests).toHaveLength(1);
  });

  for (const path of ['/setup', '/setup/profile', '/setup/quick', '/setup/providers', '/unlock']) {
    it(`asks nothing on ${path}, which reads the key's state itself`, async () => {
      const { fixture, requests } = render(path, { [UNLOCK]: { state: 'needs-setup' } });

      await fixture.whenStable();
      await Promise.resolve();
      expect(requests).toEqual([]);
      expect(go).not.toHaveBeenCalled();
    });
  }
});
