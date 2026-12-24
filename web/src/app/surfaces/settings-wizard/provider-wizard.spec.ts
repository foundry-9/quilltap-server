import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, settle } from '../../testing/dom';
import { button, EMPTY_CONFIG, field, maybeButton, mountWizard } from './spec-kit';
import { ProviderWizard } from './provider-wizard';

@Component({
  selector: 'qt-wizard-setup-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderWizard],
  template: `<qt-provider-wizard mode="setup" [firstRunStep]="3" />`,
})
class SetupHost {}

@Component({
  selector: 'qt-wizard-settings-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderWizard],
  template: `<qt-provider-wizard mode="settings" (cancelled)="cancelled()" />`,
})
class SettingsHost {
  readonly cancelled = vi.fn();
}

const step = (element: Element) => element.querySelector('h1')?.textContent;
const current = (element: Element) =>
  element.querySelector('nav[aria-label="Wizard progress"] [aria-current="step"]')?.parentElement?.textContent;

const MODELS = {
  'POST /api/v1/models?action=probe': { ok: true },
  'POST /api/v1/models': { models: ['gadget-7b'] },
};

describe('ProviderWizard', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('walks its six steps in order, holding Next until each is complete, and Back returns', async () => {
    const { element, press, says, until, choose, requests } = mountWizard(SetupHost, {
      routes: { ...EMPTY_CONFIG, ...MODELS },
    });
    await says('Step 3 of 3');
    await says('Gadgetry Local');
    // First run reads nothing of what the instance holds; the provider marks read the same list.
    expect(new Set(requests.map((r) => r.url))).toEqual(new Set(['/api/v1/providers']));
    expect(step(element)).toBe('Choose Your Providers');
    expect(maybeButton(element, 'Back')).toBeUndefined();
    expect(button(element, 'Next').disabled).toBe(true);
    await press('Gadgetry Local');
    await press('Next');

    expect(step(element)).toBe('Present Your Credentials');
    expect(current(element)).toBe('2API Keys');
    await press('Validate');
    await says('Connection validated successfully.');
    await press('Next');

    expect(step(element)).toBe('Select Your Models');
    await until(() => expect(element.querySelector('select')).not.toBeNull());
    expect(button(element, 'Next').disabled).toBe(true);
    await choose('Gadgetry Local chat model', 'gadget-7b');
    expect(maybeButton(element, 'Skip')).toBeUndefined();
    await press('Next');

    expect(step(element)).toBe('The Memory Engine');
    await press('Skip');
    expect(step(element)).toBe('The Lantern');
    await press('Next');
    expect(step(element)).toBe('Review & Confirm');
    expect(maybeButton(element, 'Next')).toBeUndefined();

    await press('Back');
    await press('Back');
    await press('Back');
    expect(step(element)).toBe('Select Your Models');
    expect(element.querySelector<HTMLSelectElement>('[aria-label="Gadgetry Local chat model"]')?.value).toBe('gadget-7b');
  });

  it('Skip forgets what an optional step was given', async () => {
    const { element, press, says } = mountWizard(SettingsHost, {
      routes: {
        ...EMPTY_CONFIG,
        'GET /api/v1/api-keys': { apiKeys: [{ id: 'k-1', provider: 'WIDGETWORKS', label: 'Pantry', isActive: true }] },
        'GET /api/v1/connection-profiles': {
          profiles: [{ id: 'p-1', name: 'House', provider: 'WIDGETWORKS', modelName: 'widget-large', isDefault: true, isCheap: false }],
        },
        'GET /api/v1/embedding-profiles': {
          profiles: [{ id: 'e-1', name: 'Files', provider: 'WIDGETWORKS', modelName: 'widget-embed', dimensions: 768, isDefault: true }],
        },
        'POST /api/v1/models': { models: ['widget-large'], modelsWithInfo: [] },
      },
    });
    // Settings starts from what the instance has: the provider is ticked and its key stands as validated.
    await says('Widgetworks');
    await vi.waitFor(async () => {
      await says('Widgetworks');
      expect(button(element, 'Widgetworks').getAttribute('aria-pressed')).toBe('true');
    });
    expect(element.textContent).not.toContain('Step 3 of 3');
    await press('Next');
    await says('Connection validated successfully.');
    await press('Next');
    await press('Next');
    expect(button(element, 'Widgetworks').getAttribute('aria-pressed')).toBe('true');
    await press('Skip');
    await press('Next');
    await says('Embeddings Skipped');
    await says('Widgetworks — widget-large');
  });

  it('in Settings, starts from a local server in use, its address shown and proved; a refused save is told once (#809)', async () => {
    const { element, press, says, until, type } = mountWizard(SettingsHost, {
      routes: {
        ...EMPTY_CONFIG,
        ...MODELS,
        'GET /api/v1/connection-profiles': {
          profiles: [
            { id: 'p-1', name: 'Attic', provider: 'GADGETRY', apiKeyId: null, baseUrl: 'http://attic.local', modelName: 'gadget-7b', isDefault: true, isCheap: false },
          ],
        },
        'PUT /api/v1/connection-profiles/p-1': () => Response.json({ error: 'The ledger is jammed' }, { status: 500 }),
      },
    });
    await until(() => expect(button(element, 'Gadgetry Local').getAttribute('aria-pressed')).toBe('true'));
    await press('Next');
    expect(field<HTMLInputElement>(element, 'Base URL').value).toBe('http://attic.local');
    expect(button(element, 'Next').disabled).toBe(false);
    await type('Base URL', 'http://cellar.local');
    expect(button(element, 'Next').disabled).toBe(true);
    await press('Validate');
    await says('Connection validated successfully.');
    for (let i = 0; i < 4; i++) await press('Next');
    await press('Save & Complete');
    await says('The ledger is jammed');
    expect(element.textContent?.split('The ledger is jammed')).toHaveLength(2);
  });

  it.each([
    ['lands', () => Response.json({ profiles: [] })],
    ['cannot be read', () => Promise.reject(new Error('No answer'))],
  ])('in Settings, offers no provider until the existing setup %s, so none is unticked by it', async (_how, answer) => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { element, fixture, press, says } = mountWizard(SettingsHost, {
      routes: { ...EMPTY_CONFIG, 'GET /api/v1/embedding-profiles': () => held.then(answer) },
    });
    // Long enough for the provider list to land.
    for (let i = 0; i < 5; i++) await settle(fixture);
    expect(maybeButton(element, 'Widgetworks')).toBeUndefined();
    await says('Loading available providers...');
    expect(button(element, 'Back').disabled).toBe(false);

    release();
    await says('Widgetworks');
    await press('Widgetworks');
    expect(button(element, 'Widgetworks').getAttribute('aria-pressed')).toBe('true');
    expect(button(element, 'Next').disabled).toBe(false);
    quiet.mockRestore();
  });

  it('in Settings, Back on the first step leaves', async () => {
    const { fixture, press, says } = mountWizard(SettingsHost, { routes: EMPTY_CONFIG });
    await says('Widgetworks');
    await press('Back');
    expect(fixture.componentInstance.cancelled).toHaveBeenCalledOnce();
  });
});
