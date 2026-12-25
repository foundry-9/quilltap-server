import type { WizardState } from '@/lib/ui/first-run/wizard-state';

import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { button, EMPTY_CONFIG, mountWizard, words } from '../spec-kit';
import { TestConfirmStep } from './test-confirm-step';

/** A chat model on one provider, a background model on another. */
const CHOSEN: Partial<WizardState> = {
  currentStep: 'confirm',
  selectedProviders: ['WIDGETWORKS', 'GADGETRY'],
  apiKeys: { WIDGETWORKS: { label: '', key: '', validated: true, apiKeyId: 'k-1' } },
  baseUrls: { GADGETRY: 'http://attic.local:11434' },
  chatConfig: { provider: 'WIDGETWORKS', model: 'widget-large' },
};
const MANUAL = { cheapConfig: { strategy: 'USER_DEFINED', provider: 'GADGETRY', model: 'gadget-7b' } } as const;

const passed = (element: Element) => element.querySelectorAll('[role="img"][aria-label="Test passed"]').length;

describe('TestConfirmStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('sums up what was chosen', () => {
    const bare = mountWizard(TestConfirmStep, { state: CHOSEN });
    expect(words(bare.element)).toContain('Chat Widgetworks — widget-large');
    expect(words(bare.element)).toContain('Cheap LLM Auto (provider selects cheapest model)');
    expect(words(bare.element)).toContain('Embeddings Skipped Images Skipped');
    clearBody();

    const full = mountWizard(TestConfirmStep, {
      state: {
        ...CHOSEN,
        ...MANUAL,
        embeddingConfig: { provider: 'WIDGETWORKS', model: 'widget-embed', dimensions: 768 },
        imageConfig: { provider: 'PICTORIAL', model: 'easel-1' },
      },
    });
    expect(words(full.element)).toContain('Cheap LLM Manual — Gadgetry Local — gadget-7b');
    expect(words(full.element)).toContain('Embeddings Widgetworks — widget-embed (768d)');
    expect(words(full.element)).toContain('Images Pictorial — easel-1 Not tested here, as a test would commission (and bill you for) an actual picture.');
  });

  it('tests a Manual background model with its own provider, address and model, and embeddings', async () => {
    const { element, press, says, sent } = mountWizard(TestConfirmStep, {
      routes: { 'POST /api/v1/models?action=probe': { ok: true } },
      state: { ...CHOSEN, ...MANUAL, embeddingConfig: { provider: 'WIDGETWORKS', model: 'widget-embed', dimensions: 768 } },
    });
    await press('Test All');
    await says('Chat, the background model and embeddings work');
    expect(passed(element)).toBe(3);
    expect(sent('POST /api/v1/models?action=probe')).toEqual([
      expect.objectContaining({ capability: 'chat', provider: 'WIDGETWORKS', apiKeyId: 'k-1', modelName: 'widget-large' }),
      expect.objectContaining({ capability: 'chat', provider: 'GADGETRY', baseUrl: 'http://attic.local:11434', modelName: 'gadget-7b' }),
      expect.objectContaining({ capability: 'embedding', provider: 'WIDGETWORKS', modelName: 'widget-embed', dimensions: 768 }),
    ]);
  });

  it('names a chat provider that was set up and will get no profile, and still saves (#991)', async () => {
    const GADGETRY_READY = {
      apiKeys: { ...CHOSEN.apiKeys, GADGETRY: { label: '', key: '', validated: true } },
    };
    const NOTE = 'no connection profile';
    const { element, press, says, sent } = mountWizard(TestConfirmStep, {
      routes: { ...EMPTY_CONFIG, 'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } } },
      state: { ...CHOSEN, ...GADGETRY_READY },
    });
    expect(words(element)).toContain(`${NOTE}: Gadgetry Local — its address is not kept`);
    expect(words(element)).toContain('on the Providers card under Connections');
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('POST /api/v1/connection-profiles')).toHaveLength(1);
    // The way to add one is still wanted after the save.
    expect(words(element)).toContain(NOTE);
    clearBody();

    for (const state of [
      { ...CHOSEN, ...GADGETRY_READY, ...MANUAL },
      { ...CHOSEN, selectedProviders: ['WIDGETWORKS'] },
      { ...CHOSEN, ...GADGETRY_READY, connectionProfileProviders: ['GADGETRY'] },
    ]) {
      expect(words(mountWizard(TestConfirmStep, { state }).element)).not.toContain(NOTE);
      clearBody();
    }
  });

  it('does not name a provider an earlier save in the same run gave a profile (#991)', async () => {
    const { fixture, element, press, says, wizard } = mountWizard(TestConfirmStep, {
      routes: { ...EMPTY_CONFIG, 'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } } },
      state: {
        ...CHOSEN,
        apiKeys: { ...CHOSEN.apiKeys, GADGETRY: { label: '', key: '', validated: true } },
      },
    });
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    wizard.dispatch({ type: 'SET_CHAT_CONFIG', config: { provider: 'GADGETRY', model: 'gadget-7b' } });
    await settle(fixture);
    expect(words(element)).toContain('Chat Gadgetry Local — gadget-7b');
    expect(words(element)).not.toContain('no connection profile');
  });

  const LOST = 'its address is not kept';
  const ON_FILE = 'its address is safely on file';
  const ATTIC = 'http://attic.local:11434';
  const GADGETRY_PROVED = { ...CHOSEN.apiKeys, GADGETRY: { label: '', key: '', validated: true } };
  const attic = { id: 'e-1', name: 'Attic', provider: 'GADGETRY', apiKeyId: null, baseUrl: ATTIC, modelName: 'gadget-embed', dimensions: 768, isDefault: true };

  it('does not say an address is lost that a saved profile holds (#1085)', () => {
    const state = { ...CHOSEN, apiKeys: GADGETRY_PROVED, profileAddresses: { GADGETRY: [ATTIC] } };
    const held = mountWizard(TestConfirmStep, { state });
    expect(words(held.element)).toContain(`no connection profile: Gadgetry Local — ${ON_FILE}`);
    expect(words(held.element)).not.toContain(LOST);
    clearBody();

    const moved = mountWizard(TestConfirmStep, { state: { ...state, baseUrls: { GADGETRY: 'http://cellar.local' } } });
    expect(words(moved.element)).toContain(LOST);
  });

  it('knows after a save which address the embedding profile holds, though the choice is then cleared (#1085)', async () => {
    const CELLAR = 'http://cellar.local';
    const embeddingConfig = { provider: 'GADGETRY', model: 'gadget-embed', dimensions: 768 };
    const saving = async (profiles: object[], baseUrl: string) => {
      const wizard = mountWizard(TestConfirmStep, {
        routes: {
          ...EMPTY_CONFIG,
          'GET /api/v1/embedding-profiles': { profiles },
          'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
          'POST /api/v1/embedding-profiles': { id: 'e-2' },
          'PUT /api/v1/embedding-profiles/e-1': {},
        },
        state: { ...CHOSEN, apiKeys: GADGETRY_PROVED, baseUrls: { GADGETRY: baseUrl }, embeddingConfig },
      });
      await wizard.press('Save & Complete');
      await wizard.says('Configuration saved successfully.');
      wizard.wizard.dispatch({ type: 'SET_EMBEDDING_CONFIG', config: null });
      await settle(wizard.fixture);
      return wizard;
    };

    // A profile made by the save.
    const made = await saving([], ATTIC);
    expect(words(made.element)).toContain(ON_FILE);
    expect(words(made.element)).not.toContain(LOST);
    clearBody();

    // One the save moved: it holds the new address, and the old one no longer.
    const moved = await saving([attic], CELLAR);
    expect(words(moved.element)).toContain(ON_FILE);
    moved.wizard.dispatch({ type: 'SET_BASE_URL', providerId: 'GADGETRY', url: ATTIC });
    await settle(moved.fixture);
    expect(words(moved.element)).toContain(LOST);
  });

  it('makes one call for Auto', async () => {
    const { press, says, sent } = mountWizard(TestConfirmStep, {
      routes: { 'POST /api/v1/models?action=probe': { ok: true } },
      state: CHOSEN,
    });
    await press('Test All');
    await says('Chat works');
    expect(sent('POST /api/v1/models?action=probe')).toHaveLength(1);
  });

  it('reports a failing background model on its own row and withholds the all-clear', async () => {
    const { element, press, says } = mountWizard(TestConfirmStep, {
      routes: {
        'POST /api/v1/models?action=probe': ({ body }) =>
          (body as { provider: string }).provider === 'GADGETRY' ? { ok: false, error: 'model not found' } : { ok: true },
      },
      state: { ...CHOSEN, ...MANUAL },
    });
    await press('Test All');
    await says('model not found');
    expect(passed(element)).toBe(1);
    expect(element.querySelector('[role="status"]')).toBeNull();
  });

  it('writes the default chat profile and the background strategy, then offers the way on', async () => {
    const finished = vi.fn();
    const { fixture, element, client, press, says, sent } = mountWizard(TestConfirmStep, {
      routes: { ...EMPTY_CONFIG, 'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } } },
      state: CHOSEN,
    });
    fixture.componentInstance.completed.subscribe(finished);
    const invalidated = vi.spyOn(client, 'invalidateQueries');

    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('POST /api/v1/connection-profiles')).toEqual([
      expect.objectContaining({
        name: 'Widgetworks - widget-large',
        provider: 'WIDGETWORKS',
        apiKeyId: 'k-1',
        modelName: 'widget-large',
        isDefault: true,
      }),
    ]);
    expect(sent('PUT /api/v1/settings/chat')).toEqual([{ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' } }]);
    expect(invalidated.mock.calls.map(([filter]) => filter?.queryKey)).toEqual(
      expect.arrayContaining([['connection-profiles'], ['settings', 'chat']]),
    );
    expect(button(element, 'Saved').disabled).toBe(true);

    expect(finished).not.toHaveBeenCalled();
    await press('Continue to Quilltap');
    expect(finished).toHaveBeenCalledOnce();
  });

  const PROFILE = {
    id: 'p-old', name: 'Widgetworks - widget-large', provider: 'WIDGETWORKS', apiKeyId: 'k-1', baseUrl: null,
    modelName: 'widget-large', isDefault: true, isCheap: false,
  };
  const over = (profiles: object[]): Record<string, RouteAnswer> => ({
    ...EMPTY_CONFIG,
    'GET /api/v1/connection-profiles': { profiles },
    'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
    'PUT /api/v1/connection-profiles/p-old': {},
  });

  it('changes nothing it was not asked to change (#268)', async () => {
    const { press, says, sent } = mountWizard(TestConfirmStep, { routes: over([PROFILE]), state: CHOSEN });
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('POST /api/v1/connection-profiles')).toEqual([]);
    expect(sent('PUT /api/v1/connection-profiles/p-old')).toEqual([]);
  });

  it('updates the existing default profile when only its model moved', async () => {
    const { press, says, sent } = mountWizard(TestConfirmStep, {
      routes: over([{ ...PROFILE, name: 'Widgetworks - widget-small', modelName: 'widget-small' }]),
      state: CHOSEN,
    });
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('PUT /api/v1/connection-profiles/p-old')).toEqual([
      expect.objectContaining({ name: 'Widgetworks - widget-large', modelName: 'widget-large', isDefault: true }),
    ]);
    expect(sent('POST /api/v1/connection-profiles')).toEqual([]);
  });

  it('saves a new key and a new address though the models are the same (#809)', async () => {
    const LOCAL = { ...PROFILE, id: 'p-cheap', name: 'Attic', provider: 'GADGETRY', apiKeyId: null, baseUrl: 'http://cellar.local', modelName: 'gadget-7b', isDefault: false, isCheap: true };
    const { press, says, sent } = mountWizard(TestConfirmStep, {
      routes: { ...over([PROFILE, LOCAL]), 'PUT /api/v1/connection-profiles/p-cheap': {} },
      state: {
        ...CHOSEN,
        ...MANUAL,
        apiKeys: { WIDGETWORKS: { label: '', key: '', validated: true, apiKeyId: 'k-new' } },
        foundConnections: { apiKeyIds: { WIDGETWORKS: 'k-1' }, baseUrls: { GADGETRY: 'http://cellar.local' } },
      },
    });
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('PUT /api/v1/connection-profiles/p-old')).toEqual([expect.objectContaining({ apiKeyId: 'k-new', modelName: 'widget-large' })]);
    expect(sent('PUT /api/v1/connection-profiles/p-cheap')).toEqual([
      expect.objectContaining({ name: 'Attic', baseUrl: 'http://attic.local:11434' }),
    ]);
  });

  it('sums up the Built-in embedder by its name, with nothing to test', () => {
    const { element } = mountWizard(TestConfirmStep, {
      state: { ...CHOSEN, embeddingConfig: { provider: 'BUILTIN', model: 'tfidf-bm25-v1' } },
    });
    expect(words(element)).toContain('Embeddings Built-in (TF-IDF) Images');
    expect(words(element)).not.toContain('BUILTIN');
  });

  it('marks nothing as tested that was changed while its test ran', async () => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const { element, fixture, press, wizard } = mountWizard(TestConfirmStep, {
      routes: { 'POST /api/v1/models?action=probe': () => held.then(() => Response.json({ ok: true })) },
      state: CHOSEN,
    });
    await press('Test All');
    wizard.dispatch({ type: 'SET_CHAT_CONFIG', config: { model: 'widget-small' } });
    answer();
    for (let i = 0; i < 5; i++) await settle(fixture);
    expect(passed(element)).toBe(0);
    expect(wizard.state().testResults).toEqual({});
  });

  it('names a new profile apart from one that has its name', async () => {
    const { press, says, sent } = mountWizard(TestConfirmStep, {
      routes: over([{ ...PROFILE, provider: 'GADGETRY', modelName: 'gadget-7b' }]),
      state: CHOSEN,
    });
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    const [made] = sent('POST /api/v1/connection-profiles') as { name: string }[];
    expect(made.name).toMatch(/^Widgetworks - widget-large.+/);
  });

  it('says why a save was refused, and a second try keeps what the first one made', async () => {
    const profiles: object[] = [];
    let jammed = true;
    const { element, press, says, sent } = mountWizard(TestConfirmStep, {
      routes: {
        ...over(profiles),
        'POST /api/v1/connection-profiles': () => {
          profiles.push(PROFILE);
          return { profile: { id: 'p-old' } };
        },
        'POST /api/v1/embedding-profiles': () => (jammed ? jsonResponse({ error: 'The ledger is jammed' }, 500) : { id: 'e-1' }),
      },
      state: { ...CHOSEN, embeddingConfig: { provider: 'WIDGETWORKS', model: 'widget-embed' } },
    });
    await press('Save & Complete');
    await says('The ledger is jammed');
    expect(button(element, 'Save & Complete').disabled).toBe(false);

    jammed = false;
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(sent('POST /api/v1/connection-profiles')).toHaveLength(1);
  });
});
