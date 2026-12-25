import { clearBody } from '../../testing/dom';
import { EMPTY_CONFIG, maybeButton, mountWizard } from '../../surfaces/settings-wizard/spec-kit';
import { PageNavigator } from '../page-navigator';
import { ProviderSetupPage } from './provider-setup-page';

describe('ProviderSetupPage', () => {
  const go = vi.fn();

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    go.mockReset();
  });

  it('is step 3 of 3: the wizard from nothing, with no way back, and Continue loads the app afresh', async () => {
    const { element, press, says, choose, until, requests } = mountWizard(ProviderSetupPage, {
      routes: {
        ...EMPTY_CONFIG,
        'POST /api/v1/models?action=probe': { ok: true },
        'POST /api/v1/models': { models: ['gadget-7b'] },
        'POST /api/v1/connection-profiles': { profile: { id: 'p-1' } },
      },
      providers: [{ provide: PageNavigator, useValue: { path: '/setup/providers', go, reload: vi.fn() } }],
    });
    await says('Step 3 of 3');
    await says('Gadgetry Local');
    expect(new Set(requests.map((r) => r.url))).toEqual(new Set(['/api/v1/providers']));
    expect(maybeButton(element, 'Back')).toBeUndefined();

    await press('Gadgetry Local');
    await press('Next');
    await press('Validate');
    await says('Connection validated successfully.');
    await press('Next');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    await choose('Gadgetry Local chat model', 'gadget-7b');
    await press('Next');
    await press('Skip');
    await press('Skip');
    await press('Save & Complete');
    await says('Configuration saved successfully.');
    expect(go).not.toHaveBeenCalled();
    await press('Continue to Quilltap');
    expect(go).toHaveBeenCalledWith('/');
  });
});
