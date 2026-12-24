import { EXISTING_KEY_MASK } from '@/lib/ui/first-run/types';

import { clearBody } from '../../../testing/dom';
import { button, field, maybeButton, mountWizard, words } from '../spec-kit';
import { ApiKeyEntryStep } from './api-key-entry-step';

const ACCEPTED = {
  'POST /api/v1/models?action=probe': { ok: true },
  'POST /api/v1/api-keys': { apiKey: { id: 'k-new', reused: false } },
  'PUT /api/v1/api-keys/k-new': {},
};

describe('ApiKeyEntryStep', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('tests a typed key, stores it once under the wizard’s label, and tells the wizard', async () => {
    const { element, type, press, says, sent, wizard } = mountWizard(ApiKeyEntryStep, {
      routes: ACCEPTED,
      state: { currentStep: 'api-keys', selectedProviders: ['WIDGETWORKS'] },
    });
    expect(field<HTMLInputElement>(element, 'Widgetworks key').type).toBe('password');
    expect(button(element, 'Validate').disabled).toBe(true);
    expect(wizard.canProceed()).toBe(false);

    await type('Widgetworks key', ' pretend-key-one ');
    await press('Validate');
    await says('Connection validated successfully.');
    expect(sent('POST /api/v1/models?action=probe')).toEqual([
      { capability: 'chat', provider: 'WIDGETWORKS', apiKey: 'pretend-key-one' },
    ]);
    expect(sent('POST /api/v1/api-keys')).toEqual([
      { provider: 'WIDGETWORKS', label: 'Widgetworks (Setup Wizard)', apiKey: 'pretend-key-one', reuseMatching: true },
    ]);
    expect(wizard.state().apiKeys['WIDGETWORKS']).toMatchObject({ validated: true, apiKeyId: 'k-new', storedByWizard: true });
    expect(button(element, 'Re-validate').disabled).toBe(false);

    // A different key is not the one validated (#332), and replaces the row this run stored.
    await type('Widgetworks key', 'pretend-key-two');
    expect(words(element)).not.toContain('Connection validated successfully.');
    expect(wizard.state().apiKeys['WIDGETWORKS'].validated).toBe(false);
    await press('Validate');
    await says('Connection validated successfully.');
    expect(sent('PUT /api/v1/api-keys/k-new')).toEqual([{ apiKey: 'pretend-key-two' }]);
    expect(sent('POST /api/v1/api-keys')).toHaveLength(1);
  });

  it('shows a key the instance holds as a mask, and tests it by its id', async () => {
    const { element, type, press, says, sent } = mountWizard(ApiKeyEntryStep, {
      routes: ACCEPTED,
      state: {
        selectedProviders: ['WIDGETWORKS'],
        apiKeys: { WIDGETWORKS: { label: 'Old', key: EXISTING_KEY_MASK, validated: true, apiKeyId: 'k-old' } },
      },
    });
    await says('Connection validated successfully.');
    expect(field<HTMLInputElement>(element, 'Widgetworks key').value).toBe(EXISTING_KEY_MASK);

    await press('Re-validate');
    await says('Re-validate');
    expect(sent('POST /api/v1/models?action=probe')).toEqual([
      { capability: 'chat', provider: 'WIDGETWORKS', apiKeyId: 'k-old' },
    ]);
    expect(sent('POST /api/v1/api-keys')).toEqual([]);

    // The person's own key is never overwritten: a new one is stored beside it.
    await type('Widgetworks key', 'pretend-key-new');
    await press('Validate');
    await says('Re-validate');
    expect(sent('POST /api/v1/api-keys')).toHaveLength(1);
  });

  it('stores nothing when the provider turns the key away, and says why', async () => {
    const { element, type, press, says, sent, wizard } = mountWizard(ApiKeyEntryStep, {
      routes: { 'POST /api/v1/models?action=probe': { ok: false, error: 'That key is counterfeit' } },
      state: { currentStep: 'api-keys', selectedProviders: ['WIDGETWORKS'] },
    });
    await type('Widgetworks key', 'pretend-key-bad');
    await press('Validate');
    await says('That key is counterfeit');
    expect(sent('POST /api/v1/api-keys')).toEqual([]);
    expect(wizard.canProceed()).toBe(false);
    expect(maybeButton(element, 'Re-validate')).toBeUndefined();
  });

  it('says the test failed when a refusal carries no sentence', async () => {
    const { type, press, says } = mountWizard(ApiKeyEntryStep, {
      routes: { 'POST /api/v1/models?action=probe': new Response('nope', { status: 502 }) },
      state: { currentStep: 'api-keys', selectedProviders: ['WIDGETWORKS'] },
    });
    await type('Widgetworks key', 'pretend-key-bad');
    await press('Validate');
    await says('Connection test failed');
  });

  it('starts an address at the provider’s default, and names the default once emptied', async () => {
    const { element, type, press, says, sent, wizard } = mountWizard(ApiKeyEntryStep, {
      routes: ACCEPTED,
      state: { selectedProviders: ['GADGETRY'] },
    });
    const box = field<HTMLInputElement>(element, 'Base URL');
    expect(box.value).toBe('http://localhost:11434');
    expect(box.placeholder).toBe('http://host:port');
    expect(element.querySelector('input[type="password"]')).toBeNull();

    await type('Base URL', '');
    await says('Default: http://localhost:11434');
    await type('Base URL', 'http://attic.local:11434');
    await press('Validate');
    await says('Connection validated successfully.');
    expect(sent('POST /api/v1/models?action=probe')).toEqual([
      { capability: 'chat', provider: 'GADGETRY', baseUrl: 'http://attic.local:11434' },
    ]);
    expect(sent('POST /api/v1/api-keys')).toEqual([]);
    expect(wizard.state().baseUrls).toEqual({ GADGETRY: 'http://attic.local:11434' });

    // Emptied, the address is the default the page names.
    await type('Base URL', '');
    await press('Validate');
    await says('Connection validated successfully.');
    expect(wizard.state().baseUrls).toEqual({ GADGETRY: 'http://localhost:11434' });
  });

  it('says so when no provider was chosen', async () => {
    const { says } = mountWizard(ApiKeyEntryStep, { state: {} });
    await says('No providers selected. Go back and select at least one provider.');
  });
});
