import type { QueryClient } from '@tanstack/angular-query';

import { INSTANCE_READY_POLL_MS } from '../data/instance-ready';
import { byText, clearBody, mount } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { PageNavigator } from './page-navigator';
import { UNLOCK_RETRY_MS, UnlockPage } from './unlock-page';

const STATE = 'GET /api/v1/system/unlock';
const UNLOCK = 'POST /api/v1/system/unlock?action=unlock';
const RETURN_KEY = 'quilltap-autolock-return';
const LOCKED = { state: 'needs-passphrase' };

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('qt-unlock-page', () => {
  let queryClient: QueryClient;
  const go = vi.fn();

  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient);
    const mounted = mount(UnlockPage, [
      { provide: PageNavigator, useValue: { path: '/unlock', pathAndSearch: '/unlock', go, reload: vi.fn() } },
    ]);
    const form = async () => {
      await vi.waitFor(() => {
        mounted.fixture.detectChanges();
        expect(mounted.element.querySelector('input[type="password"]')).not.toBeNull();
      });
      return mounted.element.querySelector('input[type="password"]') as HTMLInputElement;
    };
    const alert = () => mounted.element.querySelector('p[role="alert"]')?.textContent?.trim();
    const posts = () => requests.filter((request) => request.method === 'POST');
    return { fixture: mounted.fixture, element: mounted.element, requests, form, alert, posts };
  }

  beforeEach(() => {
    queryClient = createTestQueryClient();
    go.mockClear();
    sessionStorage.clear();
  });

  afterEach(() => {
    clearBody();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('shows a spinner, and no retry line, while it asks the key’s state', () => {
    const { element } = render({ [STATE]: LOCKED });

    expect(element.querySelector('.qt-spinner')).not.toBeNull();
    expect(element.querySelector('[role="status"]')).toBeNull();
  });

  it('asks for the passphrase on a cold start, with the field focused', async () => {
    const { element, form } = render({ [STATE]: LOCKED });
    const field = await form();

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Quilltap Awaits Your Credentials');
    expect(element.textContent).toContain(
      'Your encryption key is protected by a passphrase, rather like a safe-deposit box that requires both key and signature. Kindly supply it so the establishment may open for the day.',
    );
    expect(element.querySelector('label')?.textContent).toBe('Passphrase');
    expect(element.querySelector('label')?.getAttribute('for')).toBe(field.id);
    expect(field.placeholder).toBe('Enter your passphrase');
    expect(document.activeElement).toBe(field);
    expect(byText('Unlock', element).tagName).toBe('BUTTON');
    expect(element.textContent).not.toContain('auto-lock idle timer');
    expect(go).not.toHaveBeenCalled();
  });

  it('says the house locked itself when an auto-lock brought the page here', async () => {
    sessionStorage.setItem(RETURN_KEY, '/salon?chat=c9');
    const { element, form } = render({ [STATE]: LOCKED });
    await form();

    expect(element.querySelector('h1')?.textContent?.trim()).toBe('The Establishment Has Been Secured');
    expect(element.textContent).toContain(
      'Quilltap has locked itself after a period of inactivity, much as a conscientious butler secures the silver when the household retires for the evening. Kindly supply your passphrase to resume where you left off.',
    );
    expect(element.textContent).toContain(
      'This lock was triggered by the auto-lock idle timer. Your work remains exactly as you left it.',
    );
  });

  it('unlocks with the passphrase and returns to the app', async () => {
    const { fixture, element, form, posts } = render({ [STATE]: LOCKED, [UNLOCK]: { success: true } });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();

    byText('Unlock', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(posts()).toHaveLength(1);
    expect(posts()[0]?.url).toBe('/api/v1/system/unlock?action=unlock');
    expect(posts()[0]?.body).toEqual({ passphrase: 'copper-kettle' });
  });

  it('returns to the address the auto-lock left, and forgets it', async () => {
    sessionStorage.setItem(RETURN_KEY, '/salon?chat=c9');
    const { fixture, element, form } = render({ [STATE]: LOCKED, [UNLOCK]: { success: true } });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();

    byText('Unlock', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/salon?chat=c9'));
    expect(sessionStorage.getItem(RETURN_KEY)).toBeNull();
  });

  it('returns to the address of a page that was found locked, without blaming the idle timer', async () => {
    sessionStorage.setItem('quilltap-locked-return', '/workspace?open=home');
    const { fixture, element, form } = render({ [STATE]: LOCKED, [UNLOCK]: { success: true } });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();
    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Quilltap Awaits Your Credentials');
    expect(element.textContent).not.toContain('auto-lock idle timer');

    byText('Unlock', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/workspace?open=home'));
    expect(sessionStorage.getItem('quilltap-locked-return')).toBeNull();
  });

  it('submits on Enter', async () => {
    const { fixture, form, posts } = render({ [STATE]: LOCKED, [UNLOCK]: { success: true } });
    const field = await form();
    type(field, 'copper-kettle');
    fixture.detectChanges();

    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(posts()).toHaveLength(1);
  });

  it('wants a passphrase before it asks the server', async () => {
    const { fixture, element, form, alert, posts } = render({ [STATE]: LOCKED });
    const field = await form();

    byText('Unlock', element).click();
    fixture.detectChanges();

    expect(alert()).toBe('A passphrase is required to unlock.');
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(field.getAttribute('aria-describedby')).toBe(element.querySelector('p[role="alert"]')?.id);
    expect(posts()).toEqual([]);
  });

  it('shows the server’s sentence for a wrong passphrase, its own when there is none, and stops after three', async () => {
    let answer = jsonResponse({ error: 'Incorrect passphrase' }, 401);
    const { fixture, element, form, alert, posts } = render({ [STATE]: LOCKED, [UNLOCK]: () => answer });
    const field = await form();
    const submit = byText('Unlock', element) as HTMLButtonElement;
    type(field, 'wrong-guess');
    fixture.detectChanges();

    submit.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(alert()).toBe('Incorrect passphrase');
    });

    answer = jsonResponse({}, 401);
    submit.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(alert()).toBe('That passphrase did not work. Do try again.');
    });
    expect(submit.disabled).toBe(false);

    submit.click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(alert()).toBe(
        'Three attempts exhausted. You may set ENCRYPTION_MASTER_PEPPER as an environment variable and restart.',
      );
    });
    expect(submit.disabled).toBe(true);
    expect(field.disabled).toBe(true);
    expect(posts()).toHaveLength(3);
    expect(go).not.toHaveBeenCalled();
  });

  it('moves on to the app when another tab has unlocked it, without counting a wrong attempt', async () => {
    sessionStorage.setItem(RETURN_KEY, '/salon?chat=c9');
    let state = LOCKED;
    const { fixture, element, form, alert, posts } = render({
      [STATE]: () => state,
      [UNLOCK]: jsonResponse({ error: 'Quilltap is already unlocked.', code: 'ALREADY_UNLOCKED' }, 409),
    });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();
    state = { state: 'resolved' };

    byText('Unlock', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/salon?chat=c9'));
    fixture.detectChanges();
    expect(alert()).toBeUndefined();
    expect(posts()).toHaveLength(1);
    expect(sessionStorage.getItem(RETURN_KEY)).toBeNull();
  });

  it('moves on when it is told to wait but another tab has unlocked it', async () => {
    let state = LOCKED;
    const { fixture, element, form } = render({
      [STATE]: () => state,
      [UNLOCK]: jsonResponse({ error: 'Too many failed passphrase attempts. Try again later.' }, 429),
    });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();
    state = { state: 'resolved' };

    byText('Unlock', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
  });

  for (const [status, sentence, stateAnswer] of [
    [429, 'Too many failed passphrase attempts. Try again later.', LOCKED],
    [500, 'The database could not be reopened.', LOCKED],
    [409, 'Quilltap is already unlocked.', jsonResponse({ error: 'Compiling' }, 503)],
  ] as const) {
    it(`shows the sentence of a ${status} that leaves it locked, and never counts it as a wrong passphrase`, async () => {
      let state: RouteAnswer = LOCKED;
      const { fixture, element, form, alert, posts } = render({
        [STATE]: () => state,
        [UNLOCK]: jsonResponse({ error: sentence }, status),
      });
      type(await form(), 'copper-kettle');
      fixture.detectChanges();
      state = stateAnswer;

      for (let attempt = 1; attempt <= 4; attempt++) {
        byText('Unlock', element).click();
        await vi.waitFor(() => {
          fixture.detectChanges();
          expect(posts()).toHaveLength(attempt);
          expect(alert()).toBe(sentence);
          expect((byText('Unlock', element) as HTMLButtonElement).disabled).toBe(false);
        });
      }
      expect(go).not.toHaveBeenCalled();
    });
  }

  it('says the server may be away when the request never arrives, and does not count it as an attempt', async () => {
    const { fixture, element, form, alert } = render({
      [STATE]: LOCKED,
      [UNLOCK]: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    type(await form(), 'copper-kettle');
    fixture.detectChanges();

    for (let attempt = 0; attempt < 4; attempt++) {
      byText('Unlock', element).click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(alert()).toBe('Failed to unlock. The server may have gone on holiday.');
        expect((byText('Unlock', element) as HTMLButtonElement).disabled).toBe(false);
      });
    }
  });

  for (const state of ['resolved', 'needs-vault-storage']) {
    it(`returns to the app at once when the key is already in hand (${state})`, async () => {
      const { element } = render({ [STATE]: { state } });

      await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
      expect(element.querySelector('input')).toBeNull();
    });
  }

  it('goes to /setup when there is no key at all', async () => {
    render({ [STATE]: { state: 'needs-setup' } });

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup'));
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('says it is ringing again, and asks every two seconds, until the server gives a usable answer', async () => {
    vi.useFakeTimers();
    let answer: RouteAnswer = jsonResponse({ error: 'Compiling' }, 503);
    const { fixture, element, requests } = render({ [STATE]: () => answer });

    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(element.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'The front desk is not answering just yet. Ringing again presently…',
    );
    expect(element.querySelector('.qt-spinner')).not.toBeNull();
    expect(requests).toHaveLength(1);

    // An answer with no state is no answer either.
    answer = {};
    await vi.advanceTimersByTimeAsync(UNLOCK_RETRY_MS);
    fixture.detectChanges();
    expect(requests).toHaveLength(2);
    expect(element.querySelector('[role="status"]')).not.toBeNull();

    answer = LOCKED;
    await vi.advanceTimersByTimeAsync(UNLOCK_RETRY_MS);
    fixture.detectChanges();
    expect(element.querySelector('[role="status"]')).toBeNull();
    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Quilltap Awaits Your Credentials');

    // The form is up; the page goes on asking, in case another tab unlocks it.
    const shown = requests.length;
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS * 3);
    expect(requests.length).toBeGreaterThan(shown);
    expect(go).not.toHaveBeenCalled();

    answer = { state: 'resolved' };
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS);
    fixture.detectChanges();
    expect(go).toHaveBeenCalledTimes(1);
    const answered = requests.length;
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS * 3);
    expect(requests).toHaveLength(answered);
  });

  describe('while the form is showing, another tab unlocks it', () => {
    /** The form on fake timers, with the state answer and the unlock answer in the test's hands. */
    async function showForm(unlock: RouteAnswer = jsonResponse({ error: 'Incorrect passphrase' }, 401)) {
      vi.useFakeTimers();
      sessionStorage.setItem(RETURN_KEY, '/salon?chat=c9');
      const answers: { state: RouteAnswer } = { state: LOCKED };
      const page = render({ [STATE]: () => answers.state, [UNLOCK]: unlock });
      const pass = async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
        page.fixture.detectChanges();
      };
      await pass(0);
      const field = page.element.querySelector('input[type="password"]') as HTMLInputElement;
      expect(field).not.toBeNull();
      return { ...page, answers, pass, field, submit: byText('Unlock', page.element) as HTMLButtonElement };
    }

    it('returns to the app without a submit after three wrong passphrases have stopped the form', async () => {
      const { fixture, answers, pass, field, submit, posts } = await showForm();
      type(field, 'wrong-guess');
      fixture.detectChanges();
      for (let attempt = 0; attempt < 3; attempt++) {
        submit.click();
        await pass(0);
      }
      expect(submit.disabled).toBe(true);
      expect(field.disabled).toBe(true);
      await pass(INSTANCE_READY_POLL_MS * 2);
      expect(go).not.toHaveBeenCalled();

      answers.state = { state: 'resolved' };
      await pass(INSTANCE_READY_POLL_MS);

      expect(go.mock.calls).toEqual([['/salon?chat=c9']]);
      expect(sessionStorage.getItem(RETURN_KEY)).toBeNull();
      expect(posts()).toHaveLength(3);
    });

    it('returns to the app from an untouched form', async () => {
      const { answers, pass, posts } = await showForm();

      answers.state = { state: 'needs-vault-storage' };
      await pass(INSTANCE_READY_POLL_MS);

      expect(go.mock.calls).toEqual([['/salon?chat=c9']]);
      expect(posts()).toEqual([]);
    });

    it('goes once, to the address left for it, when it hears of its own unlock before the answer to it', async () => {
      let answerUnlock!: (answer: Response) => void;
      const pending = new Promise<Response>((resolve) => (answerUnlock = resolve));
      const { fixture, answers, pass, field, submit, posts } = await showForm(() => pending);
      type(field, 'copper-kettle');
      fixture.detectChanges();
      submit.click();
      await pass(0);
      expect(posts()).toHaveLength(1);

      answers.state = { state: 'resolved' };
      await pass(INSTANCE_READY_POLL_MS);
      answerUnlock(jsonResponse({ success: true }));
      await pass(INSTANCE_READY_POLL_MS);

      expect(go.mock.calls).toEqual([['/salon?chat=c9']]);
    });

    it('leaves the form alone when the state cannot be read, and goes on asking', async () => {
      const { element, answers, pass, alert } = await showForm();

      answers.state = jsonResponse({ error: 'Compiling' }, 503);
      await pass(INSTANCE_READY_POLL_MS * 2);
      expect(element.querySelector('input[type="password"]')).not.toBeNull();
      expect(alert()).toBeUndefined();
      expect(go).not.toHaveBeenCalled();

      answers.state = { state: 'resolved' };
      await pass(INSTANCE_READY_POLL_MS);
      expect(go).toHaveBeenCalledTimes(1);
    });

    it('stops asking once the page is gone', async () => {
      const { requests, pass } = await showForm();
      await pass(INSTANCE_READY_POLL_MS);
      clearBody();
      const asked = requests.length;

      await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS * 3);
      expect(requests).toHaveLength(asked);
    });
  });

  it('stops ringing once the page is gone', async () => {
    vi.useFakeTimers();
    const { requests } = render({ [STATE]: jsonResponse({ error: 'Compiling' }, 503) });
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toHaveLength(1);

    clearBody();
    await vi.advanceTimersByTimeAsync(UNLOCK_RETRY_MS * 3);
    expect(requests).toHaveLength(1);
  });
});
