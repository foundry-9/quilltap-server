import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { mountWizard } from '../spec-kit';
import { ModelSelectionStep } from './model-selection-step';

const TWO = { selectedProviders: ['WIDGETWORKS', 'GADGETRY', 'PICTORIAL'] };
const LISTS = {
  'POST /api/v1/models': (request: { body: unknown }) => ({
    models: (request.body as { provider: string }).provider === 'GADGETRY' ? ['gadget-7b'] : ['widget-large', 'widget-small'],
  }),
};

describe('ModelSelectionStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('asks each chat provider for its list with the key and address validated, and takes one model', async () => {
    const { element, choose, sent, until, wizard } = mountWizard(ModelSelectionStep, {
      routes: LISTS,
      state: {
        ...TWO,
        apiKeys: { WIDGETWORKS: { label: '', key: '', validated: true, apiKeyId: 'k-1' } },
        baseUrls: { GADGETRY: 'http://attic.local:11434' },
      },
    });
    await until(() => expect(element.querySelectorAll('select')).toHaveLength(2));
    expect(sent('POST /api/v1/models')).toEqual([
      { capability: 'chat', provider: 'WIDGETWORKS', apiKeyId: 'k-1' },
      { capability: 'chat', provider: 'GADGETRY', baseUrl: 'http://attic.local:11434' },
    ]);

    await choose('Widgetworks chat model', 'widget-small');
    expect(wizard.state().chatConfig).toEqual({ provider: 'WIDGETWORKS', model: 'widget-small' });
    expect(element.textContent).toContain('Selected');

    await choose('Gadgetry Local chat model', 'gadget-7b');
    expect(wizard.state().chatConfig).toEqual({ provider: 'GADGETRY', model: 'gadget-7b' });
    expect(element.querySelector<HTMLSelectElement>('[aria-label="Widgetworks chat model"]')?.value).toBe('');
  });

  it('does not ask again for a list it has', async () => {
    const { fixture, sent } = mountWizard(ModelSelectionStep, {
      state: { selectedProviders: ['GADGETRY'], availableModels: { GADGETRY: ['gadget-7b'] } },
    });
    await settle(fixture);
    expect(sent('POST /api/v1/models')).toEqual([]);
  });

  it('takes a Manual background model, and Auto forgets it', async () => {
    const { fixture, element, choose, until, wizard } = mountWizard(ModelSelectionStep, { routes: LISTS, state: TWO });
    await until(() => expect(element.querySelectorAll('select')).toHaveLength(2));
    const [auto, manual] = element.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    expect(auto.checked).toBe(true);

    manual.click();
    await settle(fixture);
    expect([...element.querySelectorAll('select option')].map((o) => o.textContent)).toContain('Select a provider');
    await choose('Provider', 'WIDGETWORKS');
    await choose('Background (cheap) model', 'widget-small');
    expect(wizard.state().cheapConfig).toEqual({ strategy: 'USER_DEFINED', provider: 'WIDGETWORKS', model: 'widget-small' });

    // Another provider means another list, so the model goes.
    await choose('Provider', 'GADGETRY');
    expect(wizard.state().cheapConfig).toEqual({ strategy: 'USER_DEFINED', provider: 'GADGETRY', model: '' });

    auto.click();
    await settle(fixture);
    expect(wizard.state().cheapConfig).toEqual({ strategy: 'PROVIDER_CHEAPEST' });
    expect(element.textContent).not.toContain('Select a provider');
  });

  it('shows Local First to whoever has it, ticked, and to nobody else', async () => {
    const LOCAL = { cheapConfig: { strategy: 'LOCAL_FIRST' }, foundCheapConfig: { strategy: 'LOCAL_FIRST' } } as const;
    const { fixture, element, wizard } = mountWizard(ModelSelectionStep, { routes: LISTS, state: { ...TWO, ...LOCAL } });
    await settle(fixture);
    const radios = () => [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);
    radios()[0].click();
    await settle(fixture);
    radios()[2].click();
    await settle(fixture);
    expect(wizard.state().cheapConfig).toEqual({ strategy: 'LOCAL_FIRST' });
  });

  it('shows why a list could not be fetched, Retry asks again, and an empty list says so', async () => {
    let fail = true;
    const { press, says } = mountWizard(ModelSelectionStep, {
      routes: {
        'POST /api/v1/models': () => (fail ? jsonResponse({ error: 'The catalogue is at the binders' }, 502) : { models: [] }),
      },
      state: { selectedProviders: ['GADGETRY'] },
    });
    await says('The catalogue is at the binders');
    fail = false;
    await press('Retry');
    await says('No models available. Ensure your API key is valid.');
  });

  it('says so when nothing chosen can chat', async () => {
    const { says } = mountWizard(ModelSelectionStep, { state: { selectedProviders: ['PICTORIAL'] } });
    await says('No chat-capable providers selected. Go back and select a provider with chat capability.');
  });
});
