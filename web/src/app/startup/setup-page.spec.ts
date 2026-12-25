import type { QueryClient } from '@tanstack/angular-query';

import { byText, clearBody, mount } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { PageNavigator } from './page-navigator';
import { SetupPage } from './setup-page';

const UNLOCK = 'GET /api/v1/system/unlock';
const SETUP = 'POST /api/v1/system/unlock?action=setup';
const STORE = 'POST /api/v1/system/unlock?action=store';
const USER_CHARACTERS = 'GET /api/v1/characters?controlledBy=user&limit=1';
const PROFILES = 'GET /api/v1/connection-profiles';
const SOMEBODY = { characters: [{ id: 'c1', name: 'Ottoline Brasswick' }] };
const A_PROFILE = { profiles: [{ id: 'p1', name: 'The House Line' }] };
const KEY = 'YS1mcmVzaGx5LW1pbnRlZC1rZXktZm9yLXRoZS1zcGVj';

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('qt-setup-page', () => {
  let queryClient: QueryClient;
  const go = vi.fn();

  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient);
    const mounted = mount(SetupPage, [
      { provide: PageNavigator, useValue: { path: '/setup', pathAndSearch: '/setup', go, reload: vi.fn() } },
    ]);
    const heading = async (text: string) => {
      await vi.waitFor(() => {
        mounted.fixture.detectChanges();
        expect(mounted.element.querySelector('h1')?.textContent?.trim()).toBe(text);
      });
    };
    const alert = () => mounted.element.querySelector('p[role="alert"]')?.textContent?.trim();
    return { fixture: mounted.fixture, element: mounted.element, requests, heading, alert };
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
    go.mockClear();
  });

  afterEach(() => {
    clearBody();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('shows a spinner while it asks what state the key is in', () => {
    const { element } = render({ [UNLOCK]: { state: 'needs-setup' } });

    expect(element.querySelector('.qt-spinner')).not.toBeNull();
    expect(element.querySelector('h1')).toBeNull();
  });

  describe('no key yet', () => {
    it('welcomes the visitor and offers to set up without a passphrase', async () => {
      const { element, heading } = render({ [UNLOCK]: { state: 'needs-setup' } });
      await heading('Welcome to Quilltap');

      expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
        'Quilltap needs an encryption key to protect your API keys and sensitive data. One will be generated automatically. You can optionally protect it with a passphrase.',
      );
      expect(element.textContent).toContain('If set, you will need to enter this passphrase each time Quilltap starts.');
      expect(byText('Set Up without Passphrase', element).tagName).toBe('BUTTON');
      expect(go).not.toHaveBeenCalled();
    });

    it('refuses a passphrase that is not confirmed, or is too short, without asking the server', async () => {
      const { fixture, element, requests, heading, alert } = render({ [UNLOCK]: { state: 'needs-setup' } });
      await heading('Welcome to Quilltap');

      type(element.querySelector('input') as HTMLInputElement, 'copper-kettle');
      fixture.detectChanges();
      const submit = byText('Set Up with Passphrase', element);
      submit.click();
      fixture.detectChanges();
      expect(alert()).toBe('Passphrases do not match');

      const [first, second] = [...element.querySelectorAll('input')] as HTMLInputElement[];
      type(first as HTMLInputElement, 'short');
      type(second as HTMLInputElement, 'short');
      fixture.detectChanges();
      submit.click();
      fixture.detectChanges();
      expect(alert()).toBe('Passphrase must be at least 8 characters');

      expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
    });

    it('generates the key, shows it on the recovery key screen, and Continue goes to the profile step', async () => {
      const { fixture, element, requests, heading } = render({
        [UNLOCK]: { state: 'needs-setup' },
        [SETUP]: { pepper: KEY, requiresRestart: false },
        [USER_CHARACTERS]: { characters: [] },
        'GET /api/v1/characters?archived=include': { characters: [] },
        [PROFILES]: { profiles: [] },
      });
      await heading('Welcome to Quilltap');

      const [first] = [...element.querySelectorAll('input')] as HTMLInputElement[];
      type(first as HTMLInputElement, 'copper-kettle');
      fixture.detectChanges();
      type(element.querySelectorAll('input')[1] as HTMLInputElement, 'copper-kettle');
      fixture.detectChanges();
      byText('Set Up with Passphrase', element).click();

      await heading('Save your recovery key');
      const post = requests.find((request) => request.method === 'POST');
      expect(post?.url).toBe('/api/v1/system/unlock?action=setup');
      expect(post?.body).toEqual({ passphrase: 'copper-kettle' });
      expect(element.querySelector('pre')?.textContent).toBe(KEY);
      expect(byText('Continue to Quilltap', element).tagName).toBe('BUTTON');
      expect(go).not.toHaveBeenCalled();

      (element.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
      fixture.detectChanges();
      byText('Continue to Quilltap', element).click();
      await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup/profile'));
      expect(go).toHaveBeenCalledTimes(1);
    });

    it('sends an empty passphrase when none is typed, and passes on the need for a restart', async () => {
      const { element, requests, heading } = render({
        [UNLOCK]: { state: 'needs-setup' },
        [SETUP]: { pepper: KEY, requiresRestart: true },
      });
      await heading('Welcome to Quilltap');

      byText('Set Up without Passphrase', element).click();

      await heading('Save your recovery key');
      expect(requests.find((request) => request.method === 'POST')?.body).toEqual({ passphrase: '' });
      expect(element.textContent).toContain('One last formality: please restart Quilltap.');
      expect(byText('Continue Anyway', element).tagName).toBe('BUTTON');
    });

    it('shows the server’s sentence when set-up is refused', async () => {
      const { fixture, element, heading, alert } = render({
        [UNLOCK]: { state: 'needs-setup' },
        [SETUP]: jsonResponse({ error: 'The key file could not be written' }, 500),
      });
      await heading('Welcome to Quilltap');

      byText('Set Up without Passphrase', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('The key file could not be written');
      });
      expect(element.querySelector('h1')?.textContent).toBe('Welcome to Quilltap');
    });

    it('says “Setup failed” when the refusal carries no sentence', async () => {
      const { fixture, element, heading, alert } = render({
        [UNLOCK]: { state: 'needs-setup' },
        [SETUP]: jsonResponse({}, 500),
      });
      await heading('Welcome to Quilltap');

      byText('Set Up without Passphrase', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('Setup failed');
      });
    });

    it('says “Failed to complete setup” when the request never arrives', async () => {
      const { fixture, element, heading, alert } = render({
        [UNLOCK]: { state: 'needs-setup' },
        [SETUP]: () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await heading('Welcome to Quilltap');

      byText('Set Up without Passphrase', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('Failed to complete setup');
      });
    });
  });

  describe('after the key', () => {
    async function continueWith(routes: Record<string, RouteAnswer>) {
      const page = render(
        Object.assign({ [UNLOCK]: { state: 'needs-setup' }, [SETUP]: { pepper: KEY } } as Record<string, RouteAnswer>, routes),
      );
      await page.heading('Welcome to Quilltap');
      byText('Set Up without Passphrase', page.element).click();
      await page.heading('Save your recovery key');
      (page.element.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
      page.fixture.detectChanges();
      byText('Continue to Quilltap', page.element).click();
      await vi.waitFor(() => expect(go).toHaveBeenCalled());
      return page;
    }

    it('goes to the provider step when the user has a character but no connection profile', async () => {
      await continueWith({ [USER_CHARACTERS]: SOMEBODY, [PROFILES]: { profiles: [] } });
      expect(go.mock.calls).toEqual([['/setup/providers']]);
    });

    it('goes to the app when neither step is owed', async () => {
      await continueWith({ [USER_CHARACTERS]: SOMEBODY, [PROFILES]: A_PROFILE });
      expect(go.mock.calls).toEqual([['/']]);
    });

    it('goes to the app when neither check will answer', async () => {
      await continueWith({
        [USER_CHARACTERS]: jsonResponse({ error: 'No' }, 500),
        [PROFILES]: jsonResponse({ error: 'No' }, 500),
      });
      expect(go.mock.calls).toEqual([['/']]);
    });
  });

  describe('the key held in an environment variable', () => {
    const ROUTES = { [UNLOCK]: { state: 'needs-vault-storage' }, [USER_CHARACTERS]: SOMEBODY, [PROFILES]: A_PROFILE };

    it('offers to store it in a key file, or to skip', async () => {
      const { element, heading } = render(ROUTES);
      await heading('Secure Your Encryption Key');

      expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
        'Your encryption key is set via environment variable. Store it in an encrypted .dbkey file so Quilltap can start without the environment variable in the future.',
      );
      expect(element.textContent).toContain(
        'If set, you will need this passphrase when starting without the environment variable.',
      );
      expect(byText('Store Key File', element).tagName).toBe('BUTTON');
      expect(byText('Skip for Now', element).tagName).toBe('BUTTON');
      expect(go).not.toHaveBeenCalled();
    });

    it('stores the key under the passphrase, then moves on', async () => {
      const { fixture, element, requests, heading } = render(Object.assign({ [STORE]: { success: true } }, ROUTES));
      await heading('Secure Your Encryption Key');

      type(element.querySelector('input') as HTMLInputElement, 'brass-monkey-9');
      fixture.detectChanges();
      type(element.querySelectorAll('input')[1] as HTMLInputElement, 'brass-monkey-9');
      fixture.detectChanges();
      byText('Store Key File', element).click();

      await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
      const post = requests.find((request) => request.method === 'POST');
      expect(post?.url).toBe('/api/v1/system/unlock?action=store');
      expect(post?.body).toEqual({ passphrase: 'brass-monkey-9' });
    });

    it('holds a mismatched passphrase back from the server', async () => {
      const { fixture, element, requests, heading, alert } = render(ROUTES);
      await heading('Secure Your Encryption Key');

      type(element.querySelector('input') as HTMLInputElement, 'brass-monkey-9');
      fixture.detectChanges();
      byText('Store Key File', element).click();
      fixture.detectChanges();

      expect(alert()).toBe('Passphrases do not match');
      expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
    });

    it('shows the server’s sentence, or its own, when storing is refused', async () => {
      let answer = jsonResponse({ error: 'The directory is read-only' }, 500);
      const { fixture, element, heading, alert } = render(Object.assign({ [STORE]: () => answer }, ROUTES));
      await heading('Secure Your Encryption Key');

      byText('Store Key File', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('The directory is read-only');
      });

      answer = jsonResponse({}, 500);
      byText('Store Key File', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('Failed to store the encryption key');
      });
      expect(go).not.toHaveBeenCalled();
    });

    it('says it failed to store the key when the request never arrives', async () => {
      const { fixture, element, heading, alert } = render(
        Object.assign(
          {
            [STORE]: () => {
              throw new TypeError('Failed to fetch');
            },
          },
          ROUTES,
        ),
      );
      await heading('Secure Your Encryption Key');

      byText('Store Key File', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('Failed to store the encryption key');
      });
    });

    it('Skip for Now moves on without storing anything', async () => {
      const { element, requests, heading } = render(ROUTES);
      await heading('Secure Your Encryption Key');

      byText('Skip for Now', element).click();

      await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
      expect(requests.filter((request) => request.method === 'POST')).toEqual([]);
    });
  });

  it('moves straight on when the key is already in hand', async () => {
    render({ [UNLOCK]: { state: 'resolved' }, [USER_CHARACTERS]: SOMEBODY, [PROFILES]: { profiles: [] } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup/providers'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('hands a key that waits for its passphrase to the unlock page', async () => {
    render({ [UNLOCK]: { state: 'needs-passphrase' } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/unlock'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  describe('when the server will not say', () => {
    it('shows the server’s sentence and offers Retry, which asks again', async () => {
      let answer: RouteAnswer = jsonResponse({ error: 'The strongroom is being dusted' }, 503);
      const { fixture, element, requests, heading } = render({ [UNLOCK]: () => answer });
      await heading('The Strongroom Will Not Answer');

      const card = element.querySelector('[role="alert"]') as HTMLElement;
      expect(card.textContent?.replace(/\s+/g, ' ')).toContain(
        'Quilltap could not learn whether its encryption key is ready. The server may still be starting up, or may have stepped out for a moment.',
      );
      expect(card.querySelector('.qt-alert-error')?.textContent).toBe('The strongroom is being dusted');
      expect(requests).toHaveLength(1);

      answer = { state: 'needs-setup' };
      byText('Retry', element).click();
      fixture.detectChanges();
      await heading('Welcome to Quilltap');
      expect(requests).toHaveLength(2);
    });

    it('says the strongroom would not say when the refusal carries no sentence', async () => {
      const { element, heading } = render({ [UNLOCK]: new Response('nope', { status: 502 }) });
      await heading('The Strongroom Will Not Answer');

      expect(element.querySelector('.qt-alert-error')?.textContent).toBe(
        'The strongroom would not say whether its encryption key is locked.',
      );
    });

    it('says the same when the answer names no state', async () => {
      const { element, heading } = render({ [UNLOCK]: {} });
      await heading('The Strongroom Will Not Answer');

      expect(element.querySelector('.qt-alert-error')?.textContent).toBe(
        'The strongroom would not say whether its encryption key is locked.',
      );
    });

    it('says it failed to check when the request never arrives', async () => {
      const { element, heading } = render({
        [UNLOCK]: () => {
          throw new TypeError('Failed to fetch');
        },
      });
      await heading('The Strongroom Will Not Answer');

      expect(element.querySelector('.qt-alert-error')?.textContent).toBe('Failed to check the encryption key status');
    });
  });
});
