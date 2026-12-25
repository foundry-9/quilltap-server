import { byText, clearBody, mount, settle } from '../../testing/dom';
import { jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { PageNavigator } from '../page-navigator';
import { ProfileSetupPage } from './profile-setup-page';

describe('ProfileSetupPage', () => {
  const go = vi.fn();

  function render(routes: Record<string, RouteAnswer> = {}) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    const mounted = mount(ProfileSetupPage, [
      { provide: PageNavigator, useValue: { path: '/setup/profile', go, reload: vi.fn() } },
    ]);
    return { ...mounted, requests };
  }

  function type(element: HTMLElement, value: string) {
    const field = element.querySelector<HTMLInputElement>('#profile-name')!;
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const CREATED: Record<string, RouteAnswer> = {
    'POST /api/v1/characters': { character: { id: 'user-1' } },
    'PUT /api/v1/user/profile': {},
    'GET /api/v1/characters?controlledBy=llm': { characters: [{ id: 'c1' }] },
    'POST /api/v1/characters/c1?action=set-default-partner': {},
  };

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    go.mockReset();
  });

  it('is step 2 of 3, with the name focused, The Resident chosen and the Express Route offered', async () => {
    const { fixture, element } = render();
    await settle(fixture);

    expect(element.textContent).toContain('Step 2 of 3');
    expect(element.querySelector('h1')?.textContent).toBe('Set Up Your Profile');
    expect(element.textContent?.replace(/\s+/g, ' ')).toContain(
      "Tell us a bit about yourself so your characters know who they're talking to.",
    );
    expect(document.activeElement).toBe(element.querySelector('#profile-name'));
    expect(byText('Take the Express Route', element).getAttribute('href')).toBe('/setup/quick');
    const pressed = [...element.querySelectorAll('[aria-pressed="true"]')];
    expect(pressed).toHaveLength(1);
    expect(pressed[0]?.textContent).toContain('The Resident');
    expect(pressed[0]?.classList.contains('qt-option-selected')).toBe(true);
    expect(element.querySelectorAll('[role="group"] button')).toHaveLength(3);
  });

  it('keeps Continue disabled until a name is typed', async () => {
    const { fixture, element } = render();
    await settle(fixture);
    const button = byText('Continue', element) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    type(element, '   ');
    await settle(fixture);
    expect(button.disabled).toBe(true);

    type(element, 'Odalys');
    await settle(fixture);
    expect(button.disabled).toBe(false);
  });

  it('asks for a name when Enter is pressed on an empty field', async () => {
    const { fixture, element, requests } = render();
    await settle(fixture);

    element.querySelector('#profile-name')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle(fixture);

    expect(element.querySelector('[role="alert"]')?.textContent).toBe('Please enter a name.');
    expect(requests).toHaveLength(0);
  });

  it('creates the profile with the chosen archetype and loads the provider step', async () => {
    const { fixture, element, requests } = render(CREATED);
    await settle(fixture);

    type(element, '  Odalys Thrupp ');
    byText('The Author', element).closest('button')!.click();
    await settle(fixture);
    byText('Continue', element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/setup/providers'));
    const create = requests.find((request) => request.method === 'POST' && request.url === '/api/v1/characters');
    expect(create?.body).toEqual({
      name: 'Odalys Thrupp',
      description: 'A creative mind who shapes worlds and breathes life into characters.',
      personality: "Imaginative, thoughtful, and expressive. Approaches characters with a storyteller's eye.",
      controlledBy: 'user',
    });
    expect(requests.find((request) => request.url === '/api/v1/user/profile')?.body).toEqual({ name: 'Odalys Thrupp' });
    expect(requests.find((request) => request.url.includes('set-default-partner'))?.body).toEqual({ partnerId: 'user-1' });
  });

  it('shows the server’s sentence and stays when the character cannot be created', async () => {
    const { fixture, element } = render({
      'POST /api/v1/characters': jsonResponse({ error: 'The register is full' }, 500),
    });
    await settle(fixture);

    type(element, 'Odalys');
    await settle(fixture);
    byText('Continue', element).click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toBe('The register is full');
    });
    expect(go).not.toHaveBeenCalled();
    expect((byText('Continue', element) as HTMLButtonElement).disabled).toBe(false);
  });

  it('says what failed when the refusal carries no sentence', async () => {
    const { fixture, element } = render({ 'POST /api/v1/characters': new Response('nope', { status: 502 }) });
    await settle(fixture);

    type(element, 'Odalys');
    await settle(fixture);
    byText('Continue', element).click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toBe('Failed to create your profile.');
    });
  });
});
