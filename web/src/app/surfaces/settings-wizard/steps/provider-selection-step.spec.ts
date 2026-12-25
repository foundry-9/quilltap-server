import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { button, mountWizard, PICTORIAL, PROVIDERS } from '../spec-kit';
import { ProviderSelectionStep } from './provider-selection-step';

describe('ProviderSelectionStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('offers a card for every provider with what it can do, and takes several', async () => {
    const { element, press, says, wizard } = mountWizard(ProviderSelectionStep, {
      routes: { 'GET /api/v1/providers': { providers: [...PROVIDERS, { ...PICTORIAL, id: 'SEEKER', type: 'search' }] } },
      state: { availableProviders: [] },
    });
    await says('Loading available providers...');
    await says('Select Your Providers');
    expect(wizard.state().availableProviders.map((p) => p.id)).toEqual(['WIDGETWORKS', 'GADGETRY', 'PICTORIAL']);

    const cards = [...element.querySelectorAll('button[aria-pressed]')];
    expect(cards.map((card) => card.querySelector('.font-semibold')?.textContent)).toEqual([
      'Widgetworks',
      'Gadgetry Local',
      'Pictorial',
    ]);
    const labels = [...cards[0].querySelectorAll('.rounded-full')].map((one) => one.textContent);
    expect(labels).toEqual(['Chat', 'Embeddings', 'Web Search']);
    await says('Select at least one provider to get started.');

    await press('Widgetworks');
    await press('Gadgetry Local');
    expect(wizard.state().selectedProviders).toEqual(['WIDGETWORKS', 'GADGETRY']);
    expect(button(element, 'Widgetworks').getAttribute('aria-pressed')).toBe('true');
    expect(button(element, 'Widgetworks').className).toContain('qt-option-selected');
    expect(element.textContent).not.toContain('Select at least one provider');

    await press('Widgetworks');
    expect(button(element, 'Widgetworks').className).toContain('qt-option-unselected');
  });

  it('warns when nothing chosen can chat', async () => {
    const { press, says, element } = mountWizard(ProviderSelectionStep, { state: {} });
    await press('Pictorial');
    await says('None of your selected providers support chat.');
    expect(element.querySelector('.qt-alert-warning')).not.toBeNull();
  });

  it('does not ask again for a list it has', () => {
    const { element } = mountWizard(ProviderSelectionStep, { state: {} });
    expect(element.textContent).not.toContain('Loading available providers...');
    expect(element.querySelectorAll('button[aria-pressed]')).toHaveLength(3);
  });

  it('says the providers could not be loaded, and Retry asks again', async () => {
    let fail = true;
    const { press, says, element } = mountWizard(ProviderSelectionStep, {
      routes: { 'GET /api/v1/providers': () => (fail ? jsonResponse({ error: 'nope' }, 500) : { providers: PROVIDERS }) },
      state: { availableProviders: [] },
    });
    await says('Failed to fetch providers');
    fail = false;
    await press('Retry');
    await says('Widgetworks');
    expect(element.textContent).not.toContain('Failed to fetch providers');
  });
});
