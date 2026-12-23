import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, mountWizard, words } from '../spec-kit';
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
    expect(wizard.state().embeddingConfig).toBeNull();
    expect(element.querySelector('select')).toBeNull();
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
