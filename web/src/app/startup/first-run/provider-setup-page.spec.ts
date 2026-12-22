import { byText, clearBody, mount, settle } from '../../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../../testing/query-harness';
import { PageNavigator } from '../page-navigator';
import { ProviderSetupPage } from './provider-setup-page';

const WIDGETWORKS = {
  id: 'WIDGETWORKS',
  name: 'WIDGETWORKS',
  type: 'llm',
  displayName: 'Widgetworks',
  description: 'Cloud models',
  abbreviation: 'WGW',
  capabilities: { chat: true, embeddings: true, imageGeneration: false, webSearch: false },
  configRequirements: { requiresApiKey: true, requiresBaseUrl: false, apiKeyLabel: 'Widgetworks key' },
};
const GADGETRY = {
  id: 'GADGETRY',
  name: 'GADGETRY',
  type: 'llm',
  displayName: 'Gadgetry Local',
  description: 'Runs at home',
  abbreviation: 'GDG',
  capabilities: { chat: true, embeddings: false, imageGeneration: false, webSearch: false },
  configRequirements: {
    requiresApiKey: false,
    requiresBaseUrl: true,
    baseUrlDefault: 'http://localhost:11434',
    baseUrlPlaceholder: 'http://host:port',
  },
};
const PICTORIAL = {
  id: 'PICTORIAL',
  name: 'PICTORIAL',
  type: 'llm',
  displayName: 'Pictorial',
  description: 'Pictures only',
  abbreviation: 'PIC',
  capabilities: { chat: false, embeddings: false, imageGeneration: true, webSearch: false },
  configRequirements: { requiresApiKey: true, requiresBaseUrl: false },
};
const PROVIDERS = { providers: [WIDGETWORKS, GADGETRY, PICTORIAL] };

const EMPTY_CONFIG: Record<string, RouteAnswer> = {
  'GET /api/v1/api-keys': { apiKeys: [] },
  'GET /api/v1/connection-profiles': { profiles: [] },
  'GET /api/v1/embedding-profiles': { profiles: [] },
  'GET /api/v1/image-profiles': { profiles: [] },
  'GET /api/v1/settings/chat': {},
};

describe('ProviderSetupPage', () => {
  const go = vi.fn();

  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const mounted = mount(ProviderSetupPage, [
      { provide: PageNavigator, useValue: { path: '/setup/providers', go, reload: vi.fn() } },
    ]);
    return { ...mounted, requests };
  }

  async function shown(fixture: { detectChanges: () => void }, element: HTMLElement, text: string) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain(text);
    });
  }

  function type(field: HTMLInputElement | null, value: string) {
    if (!field) throw new Error('No such field');
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const card = (element: HTMLElement, name: string) => byText(name, element).closest('button') as HTMLButtonElement;
  const keyField = (element: HTMLElement) => element.querySelector<HTMLInputElement>('input[id$="-key"]');
  const urlField = (element: HTMLElement) => element.querySelector<HTMLInputElement>('input[id$="-baseurl"]');
  const saveButton = (element: HTMLElement) =>
    [...element.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('Save & Complete'),
    )!;

  async function modelsListed(fixture: { detectChanges: () => void }, element: HTMLElement) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
  }

  function pickModel(element: HTMLElement, model: string) {
    const select = element.querySelector<HTMLSelectElement>('qt-model-selector select')!;
    select.value = model;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    go.mockReset();
  });

  it('is step 3 of 3 and offers one card per provider that can chat', async () => {
    const { fixture, element } = render({ 'GET /api/v1/providers': PROVIDERS });
    expect(element.textContent).toContain('Step 3 of 3');
    expect(element.textContent).toContain('Loading available providers...');

    await shown(fixture, element, 'Widgetworks');
    expect(element.querySelector('h1')?.textContent).toBe('Choose Your Providers');
    const cards = [...element.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    expect(cards.map((button) => button.querySelector('.font-semibold')?.textContent)).toEqual([
      'Widgetworks',
      'Gadgetry Local',
    ]);
    expect(cards.every((button) => button.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(card(element, 'Widgetworks').textContent).toContain('Chat');
    expect(card(element, 'Widgetworks').textContent).toContain('Embeddings');
    expect(element.textContent).toContain('Select at least one provider to get started.');
    expect(element.textContent).not.toContain('Present Your Credentials');
    expect(saveButton(element).disabled).toBe(true);
  });

  it('says the providers could not be loaded, and Retry asks again', async () => {
    let fail = true;
    const { fixture, element } = render({
      'GET /api/v1/providers': () => (fail ? jsonResponse({ error: 'nope' }, 500) : PROVIDERS),
    });
    await shown(fixture, element, 'Failed to fetch providers');

    fail = false;
    byText('Retry', element).click();
    await shown(fixture, element, 'Widgetworks');
    expect(element.textContent).not.toContain('Failed to fetch providers');
  });

  it('takes a key: tests it, stores it once under the wizard’s label, lists the models and saves one profile', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/api-keys': { apiKey: { id: 'k-new', reused: false } },
      'PUT /api/v1/api-keys/k-new': {},
      'POST /api/v1/models': { models: ['widget-large', 'widget-small'] },
      ...EMPTY_CONFIG,
      'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
      'PUT /api/v1/settings/chat': {},
    });
    await shown(fixture, element, 'Widgetworks');

    card(element, 'Widgetworks').click();
    await settle(fixture);
    expect(card(element, 'Widgetworks').getAttribute('aria-pressed')).toBe('true');
    expect(element.textContent).toContain('Present Your Credentials');
    expect(byText('Widgetworks key', element).getAttribute('for')).toBe(keyField(element)?.id);
    expect(urlField(element)).toBeNull();
    const validate = byText('Validate', element) as HTMLButtonElement;
    expect(validate.disabled).toBe(true);

    type(keyField(element), ' wk-good ');
    await settle(fixture);
    expect(validate.disabled).toBe(false);
    validate.click();

    await shown(fixture, element, 'Connection validated successfully.');
    expect(requests.find((r) => r.url === '/api/v1/models?action=probe')?.body).toEqual({
      capability: 'chat',
      provider: 'WIDGETWORKS',
      apiKey: 'wk-good',
    });
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/api-keys')?.body).toEqual({
      provider: 'WIDGETWORKS',
      label: 'Widgetworks (Setup Wizard)',
      apiKey: 'wk-good',
      reuseMatching: true,
    });
    expect(element.textContent).toContain('Re-validate');

    await modelsListed(fixture, element);
    expect(element.textContent).toContain('Primary Chat Model');
    expect(requests.find((r) => r.url === '/api/v1/models')?.body).toEqual({
      capability: 'chat',
      provider: 'WIDGETWORKS',
      apiKeyId: 'k-new',
    });
    expect(saveButton(element).disabled).toBe(true);

    pickModel(element, 'widget-small');
    await settle(fixture);
    expect(saveButton(element).disabled).toBe(false);
    saveButton(element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/connection-profiles')?.body).toEqual({
      name: 'Widgetworks - widget-small',
      provider: 'WIDGETWORKS',
      apiKeyId: 'k-new',
      baseUrl: null,
      modelName: 'widget-small',
      isDefault: true,
      isCheap: false,
      parameters: {},
    });
    expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/settings/chat')?.body).toEqual({
      cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' },
    });
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/embedding-profiles')).toBe(false);
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/image-profiles')).toBe(false);
  });

  it('re-validating a changed key replaces the row this page stored, and drops the earlier model', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/api-keys': { apiKey: { id: 'k-new', reused: false } },
      'PUT /api/v1/api-keys/k-new': {},
      'POST /api/v1/models': { models: ['widget-large'] },
    });
    await shown(fixture, element, 'Widgetworks');
    card(element, 'Widgetworks').click();
    await settle(fixture);
    type(keyField(element), 'wk-one');
    await settle(fixture);
    byText('Validate', element).click();
    await modelsListed(fixture, element);
    pickModel(element, 'widget-large');
    await settle(fixture);
    expect(saveButton(element).disabled).toBe(false);

    type(keyField(element), 'wk-two');
    await settle(fixture);
    expect(element.textContent).not.toContain('Connection validated successfully.');
    expect(element.textContent).not.toContain('Primary Chat Model');
    expect(saveButton(element).disabled).toBe(true);

    byText('Validate', element).click();
    await modelsListed(fixture, element);
    expect(requests.find((r) => r.url === '/api/v1/api-keys/k-new')?.body).toEqual({ apiKey: 'wk-two' });
    expect(requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/api-keys')).toHaveLength(1);
    expect(saveButton(element).disabled).toBe(true);
  });

  it('stores nothing when the provider turns the key away', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: false, error: 'That key is counterfeit' },
    });
    await shown(fixture, element, 'Widgetworks');
    card(element, 'Widgetworks').click();
    await settle(fixture);
    type(keyField(element), 'wk-bad');
    await settle(fixture);
    byText('Validate', element).click();

    await shown(fixture, element, 'That key is counterfeit');
    expect(requests.some((r) => r.url === '/api/v1/api-keys')).toBe(false);
    expect(element.textContent).not.toContain('Primary Chat Model');
  });

  it('says the connection test failed when a refusal carries no sentence', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': new Response('nope', { status: 502 }),
    });
    await shown(fixture, element, 'Widgetworks');
    card(element, 'Widgetworks').click();
    await settle(fixture);
    type(keyField(element), 'wk-bad');
    await settle(fixture);
    byText('Validate', element).click();

    await shown(fixture, element, 'Connection test failed');
  });

  it('takes an address alone for a provider that wants no key', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/models': { models: ['gadget-7b'] },
      ...EMPTY_CONFIG,
      'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
      'PUT /api/v1/settings/chat': {},
    });
    await shown(fixture, element, 'Gadgetry Local');
    card(element, 'Gadgetry Local').click();
    await settle(fixture);

    expect(keyField(element)).toBeNull();
    expect(byText('Base URL', element).getAttribute('for')).toBe(urlField(element)?.id);
    expect(urlField(element)?.value).toBe('http://localhost:11434');
    expect(urlField(element)?.placeholder).toBe('http://host:port');

    type(urlField(element), '');
    await settle(fixture);
    expect(element.textContent).toContain('Default: http://localhost:11434');
    type(urlField(element), 'http://attic.local:11434');
    await settle(fixture);
    byText('Validate', element).click();

    await modelsListed(fixture, element);
    expect(requests.find((r) => r.url === '/api/v1/models?action=probe')?.body).toEqual({
      capability: 'chat',
      provider: 'GADGETRY',
      baseUrl: 'http://attic.local:11434',
    });
    expect(requests.some((r) => r.url === '/api/v1/api-keys' && r.method === 'POST')).toBe(false);
    expect(requests.find((r) => r.url === '/api/v1/models')?.body).toEqual({
      capability: 'chat',
      provider: 'GADGETRY',
      baseUrl: 'http://attic.local:11434',
    });

    pickModel(element, 'gadget-7b');
    await settle(fixture);
    saveButton(element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/connection-profiles')?.body).toEqual({
      name: 'Gadgetry Local - gadget-7b',
      provider: 'GADGETRY',
      apiKeyId: null,
      baseUrl: 'http://attic.local:11434',
      modelName: 'gadget-7b',
      isDefault: true,
      isCheap: false,
      parameters: {},
    });
  });

  it('shows why the models could not be fetched, Retry asks again, and an empty list says so', async () => {
    let fail = true;
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/models': () => (fail ? jsonResponse({ error: 'The catalogue is at the binders' }, 502) : { models: [] }),
    });
    await shown(fixture, element, 'Gadgetry Local');
    card(element, 'Gadgetry Local').click();
    await settle(fixture);
    byText('Validate', element).click();

    await shown(fixture, element, 'The catalogue is at the binders');
    fail = false;
    byText('Retry', element).click();
    await shown(fixture, element, 'No models available. Ensure your API key is valid.');
    expect(saveButton(element).disabled).toBe(true);
  });

  it('keeps an existing default profile’s row rather than making a second one', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/models': { models: ['gadget-7b', 'gadget-13b'] },
      ...EMPTY_CONFIG,
      'GET /api/v1/connection-profiles': {
        profiles: [
          {
            id: 'p-old',
            name: 'Gadgetry Local - gadget-7b',
            provider: 'GADGETRY',
            apiKeyId: null,
            baseUrl: 'http://localhost:11434',
            modelName: 'gadget-7b',
            isDefault: true,
            isCheap: false,
          },
        ],
      },
      'PUT /api/v1/connection-profiles/p-old': {},
      'PUT /api/v1/settings/chat': {},
    });
    await shown(fixture, element, 'Gadgetry Local');
    card(element, 'Gadgetry Local').click();
    await settle(fixture);
    byText('Validate', element).click();
    await modelsListed(fixture, element);
    pickModel(element, 'gadget-13b');
    await settle(fixture);
    saveButton(element).click();

    await vi.waitFor(() => expect(go).toHaveBeenCalledWith('/'));
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/connection-profiles')).toBe(false);
    expect(requests.find((r) => r.url === '/api/v1/connection-profiles/p-old')?.body).toMatchObject({
      name: 'Gadgetry Local - gadget-13b',
      modelName: 'gadget-13b',
      isDefault: true,
    });
  });

  it('shows the server’s sentence when the save is refused, and stays to be tried again', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/models': { models: ['gadget-7b'] },
      ...EMPTY_CONFIG,
      'POST /api/v1/connection-profiles': jsonResponse({ error: 'The ledger is jammed' }, 500),
    });
    await shown(fixture, element, 'Gadgetry Local');
    card(element, 'Gadgetry Local').click();
    await settle(fixture);
    byText('Validate', element).click();
    await modelsListed(fixture, element);
    pickModel(element, 'gadget-7b');
    await settle(fixture);
    saveButton(element).click();

    await shown(fixture, element, 'The ledger is jammed');
    expect(go).not.toHaveBeenCalled();
    expect(saveButton(element).disabled).toBe(false);
  });

  it('keeps each provider’s own form when another is picked and the first picked again', async () => {
    const { fixture, element } = render({ 'GET /api/v1/providers': PROVIDERS });
    await shown(fixture, element, 'Widgetworks');
    card(element, 'Widgetworks').click();
    await settle(fixture);
    type(keyField(element), 'wk-kept');
    await settle(fixture);

    card(element, 'Gadgetry Local').click();
    await settle(fixture);
    expect(keyField(element)).toBeNull();
    expect([...element.querySelectorAll('button[aria-pressed="true"]')]).toHaveLength(1);

    card(element, 'Widgetworks').click();
    await settle(fixture);
    expect(keyField(element)?.value).toBe('wk-kept');
  });
});
