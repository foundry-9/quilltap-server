import { clearBody } from '../../../testing/dom';
import { WEB_SEARCH_SETTINGS_URL } from '@/lib/ui/web-search-settings';
import { mountSettings } from '../../settings/spec-harness';
import { WebSearchProviderSelect } from './web-search-provider-select';

const SETTINGS = {
  providerName: null,
  providers: [
    { providerName: 'GAZETTE', displayName: 'The Gazette', ready: true },
    { providerName: 'WIRE', displayName: 'The Wire', ready: true },
    { providerName: 'KEYLESS', displayName: 'The Keyless', ready: false },
  ],
};

describe('qt-web-search-provider-select', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  async function open(inputs: Record<string, unknown>) {
    const bed = await mountSettings(WebSearchProviderSelect, { routes: { [`GET ${WEB_SEARCH_SETTINGS_URL}`]: SETTINGS }, inputs: { inheritLabel: 'Automatic', ...inputs } });
    const select = () => bed.element.querySelector('select')!;
    await bed.until(() => expect(select().disabled).toBe(inputs['disabled'] === true));
    return { ...bed, select, options: () => [...select().options].map((one) => one.textContent?.trim()) };
  }

  it('lists only the providers that can run, and reports a choice, or null for the empty one', async () => {
    const { instance, select, options } = await open({ value: 'WIRE', selectId: 'wire' });
    expect(options()).toEqual(['Automatic', 'The Gazette', 'The Wire']);
    expect(select().value).toBe('WIRE');
    expect(select().id).toBe('wire');
    const chosen: (string | null)[] = [];
    instance.chosen.subscribe((name) => chosen.push(name));
    for (const value of ['GAZETTE', '']) {
      select().value = value;
      select().dispatchEvent(new Event('change'));
    }
    expect(chosen).toEqual(['GAZETTE', null]);
    // It shows what is saved until the save lands.
    expect(select().value).toBe('WIRE');
  });

  it('shows a saved choice that can no longer run as passed over', async () => {
    expect((await open({ value: 'KEYLESS' })).options()).toContain('The Keyless — no API key, so passed over');
    clearBody();
    const gone = await open({ value: 'TELEGRAPH' });
    expect(gone.options()).toContain('TELEGRAPH — no longer installed, so passed over');
    expect(gone.select().value).toBe('TELEGRAPH');
  });

  it('names what the empty choice gives, and stays shut when told to', async () => {
    const { options, select } = await open({ inheritLabel: (nameOf: (name: string) => string) => `Inherit (${nameOf('WIRE')})`, disabled: true, labelledBy: 'heading' });
    expect(options()[0]).toBe('Inherit (The Wire)');
    expect(select().getAttribute('aria-labelledby')).toBe('heading');
  });
});
