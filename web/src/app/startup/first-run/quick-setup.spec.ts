import { ChangeDetectionStrategy, Component } from '@angular/core';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../../testing/query-harness';
import { QuickSetup } from './quick-setup';

const requirements = (requiresApiKey: boolean, requiresBaseUrl: boolean) => ({ requiresApiKey, requiresBaseUrl });
const capabilities = (chat: boolean, embeddings: boolean, imageGeneration = false) => ({
  chat,
  embeddings,
  imageGeneration,
  webSearch: false,
});

const WIDGETWORKS = {
  id: 'WIDGETWORKS',
  name: 'WIDGETWORKS',
  type: 'llm',
  displayName: 'Widgetworks',
  description: 'Cloud models',
  abbreviation: 'WGW',
  capabilities: capabilities(true, true),
  configRequirements: { ...requirements(true, false), apiKeyLabel: 'Widgetworks key' },
};
const COGSWORTH = {
  id: 'COGSWORTH',
  name: 'COGSWORTH',
  type: 'llm',
  displayName: 'Cogsworth',
  description: 'More cloud models',
  abbreviation: 'COG',
  capabilities: capabilities(true, false),
  configRequirements: requirements(true, false),
};
const PICTORIAL = {
  id: 'PICTORIAL',
  name: 'PICTORIAL',
  type: 'llm',
  displayName: 'Pictorial',
  description: 'Pictures only',
  abbreviation: 'PIC',
  capabilities: capabilities(false, false, true),
  configRequirements: requirements(true, false),
};
const GADGETRY = {
  id: 'GADGETRY',
  name: 'GADGETRY',
  type: 'llm',
  displayName: 'Gadgetry Local',
  description: 'Runs at home',
  abbreviation: 'GDG',
  capabilities: capabilities(true, false),
  configRequirements: requirements(false, true),
};
const SEARCHLIGHT = { id: 'SEARCHLIGHT', name: 'SEARCHLIGHT', type: 'search', displayName: 'Searchlight' };

const PROVIDERS = { providers: [WIDGETWORKS, COGSWORTH, PICTORIAL, GADGETRY, SEARCHLIGHT] };
const NO_PROFILE = 'GET /api/v1/characters?controlledBy=user&limit=1';
const BUILTIN_PROFILE = { id: 'emb-builtin', name: 'Built-in', provider: 'BUILTIN', modelName: 'tfidf', isDefault: true };

/** The model lists `POST /api/v1/models` answers, by what was asked. */
function modelsRoute(chat: Record<string, string[] | Response> = {}) {
  return (request: RecordedRequest) => {
    const body = request.body as { capability: string; provider: string };
    if (body.capability === 'embedding') {
      return body.provider === 'WIDGETWORKS'
        ? { modelsWithInfo: [{ id: 'embed-small', name: 'Embed Small', dimensions: 256, description: '' }] }
        : jsonResponse({ error: 'No embeddings here' }, 400);
    }
    const answer = chat[body.provider] ?? [];
    return answer instanceof Response ? answer : { models: answer };
  };
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QuickSetup],
  template: `<qt-quick-setup [firstRunStep]="3" (completed)="completed()" />`,
})
class Host {
  readonly completed = vi.fn();
}

describe('QuickSetup', () => {
  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const mounted = mount(Host);
    return { ...mounted, requests };
  }

  async function shown(fixture: { detectChanges: () => void }, element: HTMLElement, text: string) {
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain(text);
    });
  }

  function type(field: HTMLInputElement | null | undefined, value: string) {
    if (!field) throw new Error('No such field');
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const keyField = (element: HTMLElement, provider: string) =>
    element.querySelector<HTMLInputElement>(`input[id$="-key-${provider}"]`);
  const finishButton = (element: HTMLElement) => byText('Finish and Enter Quilltap', element) as HTMLButtonElement;

  function pickModel(element: HTMLElement, model: string) {
    const select = element.querySelector<HTMLSelectElement>('qt-model-selector select')!;
    select.value = model;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says the express is delayed when the instance cannot be read, and Retry reads again', async () => {
    let fail = true;
    const { fixture, element } = render({
      'GET /api/v1/providers': () => (fail ? jsonResponse({ error: 'nope' }, 500) : PROVIDERS),
      [NO_PROFILE]: { characters: [] },
      'GET /api/v1/api-keys': { apiKeys: [] },
      'POST /api/v1/models': modelsRoute(),
    });

    await shown(fixture, element, 'The Express Is Delayed');
    expect(element.querySelector('.qt-alert-error')?.textContent).toBe('Failed to fetch providers');

    fail = false;
    byText('Retry', element).click();
    await shown(fixture, element, 'The Express Route');
    expect(element.textContent).not.toContain('The Express Is Delayed');
  });

  it('shows a spinner named Loading until the instance has answered', () => {
    const { element } = render({});
    expect(element.querySelector('.qt-spinner[role="status"]')?.textContent?.trim()).toBe('Loading');
  });

  it('asks for a name on a new instance and offers a key field per provider a key alone reaches', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [] },
      'GET /api/v1/api-keys': { apiKeys: [] },
      'POST /api/v1/models': modelsRoute(),
    });
    await shown(fixture, element, 'The Express Route');

    expect(element.textContent).toContain('Step 3 of 3');
    const name = element.querySelector<HTMLInputElement>('input[id$="-name"]');
    expect(name?.placeholder).toBe('Enter your name');
    await vi.waitFor(() => expect(document.activeElement).toBe(name));
    expect(keyField(element, 'WIDGETWORKS')?.placeholder).toBe('Widgetworks key');
    expect(keyField(element, 'COGSWORTH')?.placeholder).toBe('API key');
    expect(keyField(element, 'PICTORIAL')).not.toBeNull();
    expect(keyField(element, 'GADGETRY')).toBeNull();
    expect(keyField(element, 'SEARCHLIGHT')).toBeNull();
    expect(byText('the full tour', element).getAttribute('href')).toBe('/setup/profile');
    expect(element.textContent).toContain('The models make their entrance once a key is on file.');
    expect(element.querySelector('label[for$="-import-passphrase"]')?.textContent?.trim()).toBe("The file's passphrase");
    expect(element.textContent).not.toContain('The Memory Engine');
    expect((byText('Check Keys', element) as HTMLButtonElement).disabled).toBe(true);
    expect(finishButton(element).disabled).toBe(true);
  });

  it('asks for no name when a profile exists, and sends the full tour to the provider step', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': { apiKeys: [{ id: 'k-pic', provider: 'PICTORIAL', label: 'Pictures', isActive: true }] },
      'POST /api/v1/models': modelsRoute(),
    });
    await shown(fixture, element, 'The Express Route');

    expect(element.querySelector('input[id$="-name"]')).toBeNull();
    expect(byText('the full tour', element).getAttribute('href')).toBe('/setup/providers');
    expect(keyField(element, 'PICTORIAL')?.placeholder).toBe('A key is on file');
    expect(element.querySelector('qt-icon[title="Key on file"]')).not.toBeNull();
    expect(element.textContent).toContain(
      'None of the keys on file belongs to a provider that can chat. One more key, if you please.',
    );
  });

  it('keeps a rejected key out, says why, and holds Finish while a typed key is unchecked', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [] },
      'GET /api/v1/api-keys': { apiKeys: [] },
      'POST /api/v1/models': modelsRoute(),
      'POST /api/v1/models?action=probe': (request) =>
        (request.body as { provider: string }).provider === 'WIDGETWORKS'
          ? { ok: false, error: 'That key is counterfeit' }
          : { ok: false },
    });
    await shown(fixture, element, 'The Express Route');

    type(keyField(element, 'WIDGETWORKS'), ' wk-bad ');
    type(keyField(element, 'COGSWORTH'), 'ck-bad');
    await settle(fixture);
    expect(element.textContent).toContain('A key has been typed but not yet checked. Check Keys first, or clear the field.');

    byText('Check Keys', element).click();
    await shown(fixture, element, 'That key is counterfeit');
    expect(element.textContent).toContain('The provider did not accept this key.');
    expect(requests.find((request) => request.url === '/api/v1/models?action=probe')?.body).toEqual({
      capability: 'chat',
      provider: 'WIDGETWORKS',
      apiKey: 'wk-bad',
    });
    expect(requests.some((request) => request.method === 'POST' && request.url === '/api/v1/api-keys')).toBe(false);

    // Typing again clears that provider's complaint.
    type(keyField(element, 'WIDGETWORKS'), '');
    await settle(fixture);
    expect(element.textContent).not.toContain('That key is counterfeit');
  });

  it('stores an accepted key, lists the models, and on Finish makes the profile, the stack and the jobs', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [] },
      'GET /api/v1/api-keys': { apiKeys: [] },
      'POST /api/v1/models': modelsRoute({ WIDGETWORKS: ['widget-large', 'widget-small'] }),
      'POST /api/v1/models?action=probe': { ok: true },
      'POST /api/v1/api-keys': { apiKey: { id: 'k-new', reused: false } },
      'PUT /api/v1/api-keys/k-new': {},
      'POST /api/v1/characters': { character: { id: 'user-1' } },
      'PUT /api/v1/user/profile': {},
      'GET /api/v1/characters?controlledBy=llm': { characters: [] },
      'GET /api/v1/connection-profiles': { profiles: [] },
      'GET /api/v1/embedding-profiles': { profiles: [BUILTIN_PROFILE] },
      'GET /api/v1/image-profiles': { profiles: [] },
      'GET /api/v1/settings/chat': {},
      'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
      'POST /api/v1/embedding-profiles': { id: 'emb-1' },
      'PUT /api/v1/settings/chat': {},
      'POST /api/v1/embedding-profiles/emb-builtin?action=refit': {},
    });
    await shown(fixture, element, 'The Express Route');

    type(element.querySelector<HTMLInputElement>('input[id$="-name"]'), ' Odalys Thrupp ');
    type(keyField(element, 'WIDGETWORKS'), 'wk-good');
    await settle(fixture);
    byText('Check Keys', element).click();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    expect(requests.find((request) => request.method === 'POST' && request.url === '/api/v1/api-keys')?.body).toEqual({
      provider: 'WIDGETWORKS',
      label: 'Widgetworks (Quick Setup)',
      apiKey: 'wk-good',
      reuseMatching: true,
    });
    expect(element.querySelector('qt-icon[title="Key on file"]')).not.toBeNull();
    expect(
      requests.find((r) => r.url === '/api/v1/models' && (r.body as { capability: string }).capability === 'chat')?.body,
    ).toEqual({ capability: 'chat', provider: 'WIDGETWORKS', apiKeyId: 'k-new' });
    expect(element.querySelector('qt-model-selector select')?.getAttribute('aria-label')).toBe('Widgetworks chat model');

    // The memory engine starts on the provider's first embedding model.
    await shown(fixture, element, 'Widgetworks — Embed Small');
    const prose = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(prose).toContain(
      "The model your characters shall speak through. Background chores go to the same provider's most economical model, without your having to ask.",
    );
    expect(prose).toContain(
      "What files your characters' memories so the right one may be found again. The filing begins the moment you finish, and carries on behind the scenes.",
    );
    const embedding = element.querySelector<HTMLSelectElement>('select[id$="-embedding"]')!;
    expect(embedding.value).toBe('WIDGETWORKS::embed-small');
    expect(finishButton(element).disabled).toBe(true);

    // Re-checking a changed key replaces the row this page stored.
    type(keyField(element, 'WIDGETWORKS'), 'wk-better');
    await settle(fixture);
    byText('Check Keys', element).click();
    await vi.waitFor(() =>
      expect(requests.find((request) => request.url === '/api/v1/api-keys/k-new')?.body).toEqual({ apiKey: 'wk-better' }),
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });

    pickModel(element, 'widget-large');
    await settle(fixture);
    expect(finishButton(element).disabled).toBe(false);
    finishButton(element).click();

    await vi.waitFor(() => expect(fixture.componentInstance.completed).toHaveBeenCalledTimes(1));
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/characters')?.body).toMatchObject({
      name: 'Odalys Thrupp',
      controlledBy: 'user',
      description: 'A regular presence in this space, here to connect and converse with the characters who live here.',
    });
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/connection-profiles')?.body).toEqual({
      name: 'Widgetworks - widget-large',
      provider: 'WIDGETWORKS',
      apiKeyId: 'k-new',
      baseUrl: null,
      modelName: 'widget-large',
      isDefault: true,
      isCheap: false,
      parameters: {},
    });
    expect(requests.find((r) => r.method === 'POST' && r.url === '/api/v1/embedding-profiles')?.body).toEqual({
      name: 'Widgetworks - embed-small',
      provider: 'WIDGETWORKS',
      apiKeyId: 'k-new',
      baseUrl: null,
      modelName: 'embed-small',
      dimensions: 256,
      isDefault: true,
    });
    expect(requests.find((r) => r.method === 'PUT' && r.url === '/api/v1/settings/chat')?.body).toEqual({
      cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' },
    });
    // A provider's embedding profile starts its own jobs.
    expect(requests.some((r) => r.url.includes('action=refit'))).toBe(false);
  });

  it('starts the Built-in jobs itself when Built-in is the memory engine', async () => {
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': { apiKeys: [{ id: 'k-cog', provider: 'COGSWORTH', label: 'Cogs', isActive: true }] },
      'POST /api/v1/models': modelsRoute({ COGSWORTH: ['cog-one'] }),
      'GET /api/v1/connection-profiles': { profiles: [] },
      'GET /api/v1/embedding-profiles': { profiles: [BUILTIN_PROFILE] },
      'GET /api/v1/image-profiles': { profiles: [] },
      'GET /api/v1/settings/chat': {},
      'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
      'PUT /api/v1/settings/chat': {},
      'POST /api/v1/embedding-profiles/emb-builtin?action=refit': {},
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    expect(element.querySelector<HTMLSelectElement>('select[id$="-embedding"]')?.value).toBe('BUILTIN');
    expect(element.textContent).toContain('Built-in (TF-IDF) — free, matches by shared words');
    // One chat provider: no provider list to choose from.
    expect(element.querySelector('select[id$="-chat-provider"]')).toBeNull();

    pickModel(element, 'cog-one');
    await settle(fixture);
    finishButton(element).click();

    await vi.waitFor(() => expect(fixture.componentInstance.completed).toHaveBeenCalled());
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/characters')).toBe(false);
    expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/embedding-profiles')).toBe(false);
    expect(requests.some((r) => r.url === '/api/v1/embedding-profiles/emb-builtin?action=refit')).toBe(true);
  });

  it('offers the provider when two can chat, and a model picked for one is no choice for the other', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': {
        apiKeys: [
          { id: 'k-off', provider: 'WIDGETWORKS', label: 'Retired', isActive: false },
          { id: 'k-wgw', provider: 'WIDGETWORKS', label: 'Widgets', isActive: true },
          { id: 'k-cog', provider: 'COGSWORTH', label: 'Cogs', isActive: true },
        ],
      },
      'POST /api/v1/models': modelsRoute({ WIDGETWORKS: ['widget-large'], COGSWORTH: ['cog-one'] }),
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    const provider = element.querySelector<HTMLSelectElement>('select[id$="-chat-provider"]')!;
    expect([...provider.options].map((option) => option.textContent?.trim())).toEqual(['Widgetworks', 'Cogsworth']);

    pickModel(element, 'widget-large');
    await settle(fixture);
    expect(finishButton(element).disabled).toBe(false);

    provider.value = 'COGSWORTH';
    provider.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')?.getAttribute('aria-label')).toBe('Cogsworth chat model');
    });
    expect(finishButton(element).disabled).toBe(true);
  });

  it('shows why the models could not be fetched, and Retry asks again', async () => {
    let fail = true;
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': { apiKeys: [{ id: 'k-cog', provider: 'COGSWORTH', label: 'Cogs', isActive: true }] },
      'POST /api/v1/models': (request) =>
        fail ? jsonResponse({ error: 'The catalogue is at the binders' }, 502) : modelsRoute({ COGSWORTH: ['cog-one'] })(request),
    });

    await shown(fixture, element, 'The catalogue is at the binders');
    fail = false;
    byText('Retry', element).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    expect(element.textContent).not.toContain('The catalogue is at the binders');
  });

  it('refuses a file that is not a key export, and reports what an import brought aboard', async () => {
    let keys = [] as Array<{ id: string; provider: string; label: string; isActive: boolean }>;
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': () => ({ apiKeys: keys }),
      'POST /api/v1/models': modelsRoute({ COGSWORTH: ['cog-one'] }),
      'POST /api/v1/api-keys?action=import': () => {
        keys = [{ id: 'k-cog', provider: 'COGSWORTH', label: 'Cogs', isActive: true }];
        return { imported: 2, skipped: 1, errors: ['One key had no provider.'] };
      },
    });
    await shown(fixture, element, 'The Express Route');
    const fileField = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const passphrase = element.querySelector<HTMLInputElement>('input[id$="-import-passphrase"]')!;
    const importButton = byText('Import Keys', element) as HTMLButtonElement;

    function choose(text: string) {
      Object.defineProperty(fileField, 'files', { configurable: true, value: [new File([text], 'keys.json')] });
      fileField.dispatchEvent(new Event('change', { bubbles: true }));
    }

    expect(passphrase.disabled).toBe(true);
    choose('{"format":"something-else"}');
    await shown(fixture, element, 'That is not a Quilltap API-key export file.');
    expect(importButton.disabled).toBe(true);

    const exported = { format: 'quilltap-apikeys', keys: [] };
    choose(JSON.stringify(exported));
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(passphrase.disabled).toBe(false);
    });
    expect(element.textContent).not.toContain('That is not a Quilltap API-key export file.');
    type(passphrase, 'open sesame');
    await settle(fixture);
    importButton.click();

    await shown(fixture, element, '2 keys brought aboard, 1 already on file.');
    expect(element.querySelector('[role="alert"]')?.textContent).toBe('One key had no provider.');
    expect(requests.find((request) => request.url === '/api/v1/api-keys?action=import')?.body).toEqual({
      file: exported,
      passphrase: 'open sesame',
      duplicateHandling: 'skip',
    });
    // The imported key is on file: its provider's models arrive.
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    expect(passphrase.value).toBe('');
  });

  it('shows the server’s sentence when an import is refused', async () => {
    const { fixture, element } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [{ id: 'user-1' }] },
      'GET /api/v1/api-keys': { apiKeys: [] },
      'POST /api/v1/models': modelsRoute(),
      'POST /api/v1/api-keys?action=import': jsonResponse({ error: 'Wrong passphrase' }, 400),
    });
    await shown(fixture, element, 'The Express Route');
    const fileField = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileField, 'files', {
      configurable: true,
      value: [new File(['{"format":"quilltap-apikeys"}'], 'keys.json')],
    });
    fileField.dispatchEvent(new Event('change', { bubbles: true }));
    const passphrase = element.querySelector<HTMLInputElement>('input[id$="-import-passphrase"]')!;
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(passphrase.disabled).toBe(false);
    });
    type(passphrase, 'guess');
    await settle(fixture);
    byText('Import Keys', element).click();

    await shown(fixture, element, 'Wrong passphrase');
  });

  it('says the arrangements could not be saved, and lets Finish be tried again without a second profile', async () => {
    let refuse = true;
    const { fixture, element, requests } = render({
      'GET /api/v1/providers': PROVIDERS,
      [NO_PROFILE]: { characters: [] },
      'GET /api/v1/api-keys': { apiKeys: [{ id: 'k-cog', provider: 'COGSWORTH', label: 'Cogs', isActive: true }] },
      'POST /api/v1/models': modelsRoute({ COGSWORTH: ['cog-one'] }),
      'POST /api/v1/characters': { character: { id: 'user-1' } },
      'PUT /api/v1/user/profile': {},
      'GET /api/v1/characters?controlledBy=llm': { characters: [] },
      'GET /api/v1/connection-profiles': { profiles: [] },
      'GET /api/v1/embedding-profiles': { profiles: [] },
      'GET /api/v1/image-profiles': { profiles: [] },
      'GET /api/v1/settings/chat': {},
      'POST /api/v1/connection-profiles': () =>
        refuse ? jsonResponse({ error: 'The ledger is jammed' }, 500) : { profile: { id: 'p-1' } },
      'PUT /api/v1/settings/chat': {},
    });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-model-selector select')).not.toBeNull();
    });
    type(element.querySelector<HTMLInputElement>('input[id$="-name"]'), 'Odalys');
    pickModel(element, 'cog-one');
    await settle(fixture);
    finishButton(element).click();

    await shown(fixture, element, 'The ledger is jammed');
    expect(fixture.componentInstance.completed).not.toHaveBeenCalled();
    expect(element.querySelector('input[id$="-name"]')).toBeNull();

    refuse = false;
    await settle(fixture);
    finishButton(element).click();
    await vi.waitFor(() => expect(fixture.componentInstance.completed).toHaveBeenCalledTimes(1));
    expect(requests.filter((r) => r.method === 'POST' && r.url === '/api/v1/characters')).toHaveLength(1);
  });
});
