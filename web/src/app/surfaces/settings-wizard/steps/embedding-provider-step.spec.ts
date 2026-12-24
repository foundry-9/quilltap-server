import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, mountWizard, WIDGETWORKS, words } from '../spec-kit';
import { EmbeddingProviderStep } from './embedding-provider-step';

const LIST = {
  'POST /api/v1/models': {
    modelsWithInfo: [{ id: 'widget-embed', name: 'Widget Embed', dimensions: 768, description: 'Small and quick' }],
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
