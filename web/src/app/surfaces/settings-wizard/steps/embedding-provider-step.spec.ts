import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, mountWizard, WIDGETWORKS, words } from '../spec-kit';
import { EmbeddingProviderStep } from './embedding-provider-step';

const LIST = {
  'POST /api/v1/models': {
    modelsWithInfo: [{ id: 'widget-embed', name: 'Widget Embed', dimensions: 768, description: 'Small and quick' }],
  },
};

/** Embeds, at an address; the server says what it has installed. */
const ATTIC = {
  ...WIDGETWORKS,
  id: 'ATTIC',
  displayName: 'Attic Server',
  configRequirements: { requiresApiKey: false, requiresBaseUrl: true },
};
const ATTIC_STATE = {
  availableProviders: [WIDGETWORKS, ATTIC],
  selectedProviders: ['ATTIC'],
  baseUrls: { ATTIC: 'http://attic.local:11434' },
};
const PROBE = 'POST /api/v1/models?action=probe';
const INSTALLED = {
  'POST /api/v1/models': {
    modelsWithInfo: [
      { id: 'widget-embed:latest', name: 'Widget Embed', dimensions: 768 },
      { id: 'filing-clerk:latest', name: 'filing-clerk:latest' },
    ],
  },
};

describe('EmbeddingProviderStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('takes a provider and a model, with the vectors it makes', async () => {
    const { element, press, choose, until, sent, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: LIST,
      state: { selectedProviders: ['WIDGETWORKS', 'GADGETRY'] },
    });
    expect(element.querySelector('[role="group"]')?.getAttribute('aria-labelledby')).toBe(
      [...element.querySelectorAll('p')].find((p) => p.textContent === 'Embedding Provider')?.id,
    );
    expect(element.querySelectorAll('button')).toHaveLength(2);

    await press('Widgetworks');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    expect(sent('POST /api/v1/models')).toEqual([{ capability: 'embedding', provider: 'WIDGETWORKS', source: 'builtin' }]);
    await choose('Embedding model', 'widget-embed');
    expect(wizard.state().embeddingConfig).toEqual({ provider: 'WIDGETWORKS', model: 'widget-embed', dimensions: 768 });
    expect(words(element)).toContain('Widget Embed produces 768-dimensional vectors. Small and quick');

    await press('Built-in (TF-IDF)');
    expect(wizard.state().embeddingConfig).toEqual({ provider: 'BUILTIN', model: 'tfidf-bm25-v1' });
    expect(element.querySelector('select')).toBeNull();

    // Another provider with no model yet is no choice, and the last one is dropped (#809).
    await press('Widgetworks');
    expect(wizard.state().embeddingConfig).toBeNull();
  });

  it('offers the models of the provider picked last, whichever list lands last (#809)', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const embeds = { ...WIDGETWORKS, id: 'SPROCKETS', displayName: 'Sprockets' };
    const list = (id: string) => Response.json({ modelsWithInfo: [{ id, name: id, dimensions: 8 }] });
    const { element, fixture, press, until } = mountWizard(EmbeddingProviderStep, {
      routes: {
        'POST /api/v1/models': ({ body }) =>
          (body as { provider: string }).provider === 'WIDGETWORKS' ? held.then(() => list('widget-embed')) : list('sprocket-embed'),
      },
      state: { availableProviders: [WIDGETWORKS, embeds], selectedProviders: ['WIDGETWORKS', 'SPROCKETS'] },
    });
    const offered = () => [...element.querySelectorAll('option')].slice(1).map((o) => o.value);
    await press('Widgetworks');
    await press('Sprockets');
    await until(() => expect(offered()).toEqual(['sprocket-embed']));
    release();
    for (let i = 0; i < 5; i++) await settle(fixture);
    expect(offered()).toEqual(['sprocket-embed']);
  });

  it('shows a preloaded Built-in profile as the Built-in option (#268)', () => {
    const { element, requests } = mountWizard(EmbeddingProviderStep, {
      state: { embeddingConfig: { provider: 'BUILTIN', model: 'tfidf' } },
    });
    expect(button(element, 'Built-in (TF-IDF)').getAttribute('aria-pressed')).toBe('true');
    expect(requests).toEqual([]);
  });

  it('starts from a preloaded profile, with its model chosen', async () => {
    const { element, until } = mountWizard(EmbeddingProviderStep, {
      routes: LIST,
      state: { selectedProviders: ['WIDGETWORKS'], embeddingConfig: { provider: 'WIDGETWORKS', model: 'widget-embed' } },
    });
    await until(() => expect(element.querySelector('select')?.value).toBe('widget-embed'));
  });

  it('lists what the server at an address has installed, and measures a model of unknown size (#992)', async () => {
    const { element, press, choose, until, sent, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: { ...INSTALLED, [PROBE]: { ok: true, dimensions: 640 } },
      state: ATTIC_STATE,
    });
    await press('Attic Server');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    expect(sent('POST /api/v1/models')).toEqual([
      { capability: 'embedding', provider: 'ATTIC', baseUrl: 'http://attic.local:11434', source: 'auto' },
    ]);
    expect([...element.querySelectorAll('option')].slice(1).map(words)).toEqual(['Widget Embed (768d)', 'filing-clerk:latest']);

    await choose('Embedding model', 'widget-embed:latest');
    expect(sent(PROBE)).toEqual([]);

    await choose('Embedding model', 'filing-clerk:latest');
    await until(() =>
      expect(wizard.state().embeddingConfig).toEqual({ provider: 'ATTIC', model: 'filing-clerk:latest', dimensions: 640 }),
    );
    expect(sent(PROBE)).toEqual([
      { capability: 'embedding', provider: 'ATTIC', baseUrl: 'http://attic.local:11434', modelName: 'filing-clerk:latest' },
    ]);
    await until(() => expect(words(element)).toContain('filing-clerk:latest produces 640-dimensional vectors.'));
  });

  it('leaves the size unset, with the reason, when the model will not embed (#992)', async () => {
    const { element, press, choose, until, says, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: { ...INSTALLED, [PROBE]: { ok: false, error: 'model not loaded' } },
      state: ATTIC_STATE,
    });
    await press('Attic Server');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    await choose('Embedding model', 'filing-clerk:latest');
    await says('model not loaded');
    expect(wizard.state().embeddingConfig).toEqual({ provider: 'ATTIC', model: 'filing-clerk:latest', dimensions: undefined });

    await choose('Embedding model', 'widget-embed:latest');
    expect(words(element)).not.toContain('model not loaded');
  });

  it('ignores a size that arrives after another choice was made (#992)', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { element, fixture, press, choose, until, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: { ...INSTALLED, [PROBE]: () => held.then(() => Response.json({ ok: true, dimensions: 640 })) },
      state: ATTIC_STATE,
    });
    await press('Attic Server');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    await choose('Embedding model', 'filing-clerk:latest');
    expect(words(element)).toContain('Taking the measure of its vectors...');
    await choose('Embedding model', 'widget-embed:latest');
    release();
    for (let i = 0; i < 5; i++) await settle(fixture);
    expect(wizard.state().embeddingConfig).toEqual({ provider: 'ATTIC', model: 'widget-embed:latest', dimensions: 768 });
    expect(words(element)).not.toContain('Taking the measure');
  });

  it('keeps the saved name of a model the server lists as :latest (#992)', async () => {
    const saved = { provider: 'ATTIC', model: 'widget-embed', dimensions: 768 };
    const { element, choose, until, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: { ...INSTALLED, [PROBE]: { ok: true, dimensions: 640 } },
      state: {
        ...ATTIC_STATE,
        embeddingConfig: saved,
        existingProfiles: { embedding: { id: 'p1', name: 'Attic', provider: 'ATTIC', model: 'widget-embed' } },
      },
    });
    await until(() => expect(element.querySelector('select')?.value).toBe('widget-embed:latest'));
    expect(element.querySelectorAll('option')).toHaveLength(3);
    expect(wizard.state().embeddingConfig).toEqual(saved);

    // Away and back again is no change of model, or everything would be embedded anew.
    await choose('Embedding model', 'filing-clerk:latest');
    await choose('Embedding model', 'widget-embed:latest');
    expect(wizard.state().embeddingConfig).toEqual(saved);
  });

  it('still offers a saved model the server no longer lists, after another was picked too (#992)', async () => {
    const saved = { provider: 'ATTIC', model: 'long-gone', dimensions: 512 };
    const { element, choose, until, wizard } = mountWizard(EmbeddingProviderStep, {
      routes: INSTALLED,
      state: {
        ...ATTIC_STATE,
        embeddingConfig: saved,
        existingProfiles: { embedding: { id: 'p1', name: 'Attic', provider: 'ATTIC', model: 'long-gone' } },
      },
    });
    await until(() => expect(element.querySelector('select')?.value).toBe('long-gone'));
    expect(wizard.state().embeddingConfig).toEqual(saved);

    await choose('Embedding model', 'widget-embed:latest');
    await choose('Embedding model', 'long-gone');
    expect(wizard.state().embeddingConfig).toEqual(saved);
  });

  it('says when no chosen provider embeds, and when a list could not be fetched', async () => {
    const none = mountWizard(EmbeddingProviderStep, { state: { selectedProviders: ['GADGETRY'] } });
    await none.says('None of your selected providers support embeddings.');
    clearBody();

    const refused = mountWizard(EmbeddingProviderStep, {
      routes: { 'POST /api/v1/models': jsonResponse({ error: 'nope' }, 502) },
      state: { selectedProviders: ['WIDGETWORKS'] },
    });
    await refused.press('Widgetworks');
    await refused.says('Failed to fetch embedding models');
  });
});
