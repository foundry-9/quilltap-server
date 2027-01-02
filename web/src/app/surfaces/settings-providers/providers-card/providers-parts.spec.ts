import { signal } from '@angular/core';

import { PROVIDERS_VIEW_STORAGE_KEY } from '@/lib/settings/provider-groups';
import type { RouteAnswer } from '../../../testing/query-harness';
import { clearBody } from '../../../testing/dom';
import { SettingsCardContext } from '../../settings/settings-card-context';
import { ProvidersCard } from '../../settings/providers/providers-card';
import { PROVIDERS_CARD_PARTS_MAP, SETTINGS_CARD_VIEW_MAP } from '../../settings/settings-card-map';
import { PROVIDERS_CARD_PARTS } from '../../settings/settings-card-views';
import { button, field, mountSettings } from '../../settings/spec-harness';
import { EDITOR_ROUTES, KEYS, dialog, words } from '../spec-kit';

/** The Providers card with this lane's parts in its slots, as the settings page mounts it. */
describe('the Providers card’s editors, key cards and Add menu', () => {
  beforeEach(() => localStorage.removeItem(PROVIDERS_VIEW_STORAGE_KEY));
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  async function open(routes: Record<string, RouteAnswer> = {}) {
    const context = { focusCard: signal(null), focusProvider: signal(null), focusKind: signal(null), highlight: signal([]) };
    const bed = await mountSettings(ProvidersCard, {
      providers: [
        { provide: SettingsCardContext, useValue: context },
        { provide: PROVIDERS_CARD_PARTS_MAP, useValue: PROVIDERS_CARD_PARTS },
        { provide: SETTINGS_CARD_VIEW_MAP, useValue: {} },
      ],
      routes: {
        ...EDITOR_ROUTES,
        'GET /api/v1/connection-profiles': {
          profiles: [
            { id: 'c1', name: 'Daily', provider: 'OPENAI', apiKeyId: 'key-openai', modelName: 'gpt-5', parameters: {} },
            { id: 'c3', name: 'By hand', provider: 'OPENAI', transport: 'courier', parameters: {} },
          ],
        },
        ...routes,
      },
    });
    const sections = () => [...bed.element.querySelectorAll<HTMLElement>('[data-provider]')];
    await bed.until(() => expect(sections().length).toBeGreaterThan(3));
    for (const section of sections()) section.querySelector('button')!.click();
    await bed.until(() => expect(bed.element.querySelector('[data-provider="OPENAI"] qt-api-key-card')).not.toBeNull());
    await bed.until(() => expect(bed.element.querySelectorAll('qt-provider-add-menu')).toHaveLength(sections().length));
    const card = (provider: string) => bed.element.querySelector<HTMLElement>(`[data-provider="${provider}"]`)!;
    const menu = async (provider: string, label: string) => {
      button(`Add to ${label}`, card(provider)).click();
      await bed.until(() => expect(document.querySelectorAll('[role="menuitem"]').length).toBe(4));
      return [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    };
    return { ...bed, card, menu };
  }
  const offered = (entries: HTMLButtonElement[]) => entries.filter((one) => !one.disabled && one.getAttribute('aria-disabled') !== 'true').map((one) => one.textContent?.trim());

  it('offers what the provider can hold, and opens each editor on it', async () => {
    const { menu, until } = await open();
    const entries = await menu('OPENAI', 'OpenAI');
    expect(entries.map((one) => one.textContent?.trim())).toEqual(['API key', 'Connection profile', 'Image profile', 'Embedding profile']);
    expect(offered(entries)).toEqual(['API key', 'Connection profile']);
    entries[0]!.click();
    await until(() => expect(words(dialog())).toContain('Add New API Key'));
    await until(() => expect(field<HTMLSelectElement>('Provider *').value).toBe('OPENAI'));
    button('Cancel').click();
    await until(() => expect(dialog()).toBeNull());
    (await menu('ACME_PAINT', 'Acme Paint'))[2]!.click();
    await until(() => expect(words(dialog())).toContain('Create Image Profile'));
    expect(field<HTMLSelectElement>('Provider *').value).toBe('ACME_PAINT');
  });

  it('offers the Courier a connection profile alone, and opens it on the Courier', async () => {
    const { menu, until, element } = await open();
    const card = [...element.querySelectorAll<HTMLElement>('[data-provider]')].find((one) => one.textContent?.includes('By hand'))!;
    const label = card.querySelector('[aria-label^="Add to "]')!.getAttribute('aria-label')!.slice('Add to '.length);
    const entries = await menu(card.dataset['provider']!, label);
    expect(offered(entries)).toEqual(['Connection profile']);
    entries[1]!.click();
    await until(() => expect(field<HTMLSelectElement>('Transport *').value).toBe('courier'));
  });

  it('opens a stored profile, and tests and deletes a key with one question open at a time', async () => {
    let keys = KEYS;
    const { card, until } = await open({
      'GET /api/v1/api-keys': () => ({ apiKeys: keys }),
      'POST /api/v1/api-keys/key-openai?action=test': { valid: true },
      'DELETE /api/v1/api-keys/key-openai': () => {
        keys = KEYS.filter((key) => key.id !== 'key-openai');
        return { success: true };
      },
      'DELETE /api/v1/api-keys/key-openai-2': () => new Response('{"error":"It is in use"}', { status: 409 }),
    });
    card('OPENAI').querySelector<HTMLElement>('.qt-settings-provider-profile-row')!.click();
    await until(() => expect(words(dialog())).toContain('Edit Connection Profile'));
    button('Cancel').click();
    await until(() => expect(dialog()).toBeNull());

    const key = (label: string) => [...card('OPENAI').querySelectorAll<HTMLElement>('qt-api-key-card')].find((one) => one.textContent?.includes(label) && (label !== 'OpenAI key' || !one.textContent.includes('Second')))!;
    expect(key('OpenAI key').querySelector('qt-persona-badge')).not.toBeNull();
    button('Test', key('OpenAI key')).click();
    await until(() => expect(words(key('OpenAI key'))).toContain('✓ Key is valid'));
    button('Delete', key('Second')).click();
    await until(() => button('Delete key', key('Second')));
    button('Delete key', key('Second')).click();
    await until(() => expect(words()).toContain('It is in use'));
    button('Delete', key('OpenAI key')).click();
    await until(() => expect(words(key('Second'))).not.toContain('Delete this API key?'));
    button('Delete key', key('OpenAI key')).click();
    await until(() => expect(card('OPENAI').querySelectorAll('qt-api-key-card')).toHaveLength(1));
  });

  it('shows a key that is switched off under its provider, with the switch', async () => {
    let isActive = false;
    const { card, until, requests } = await open({
      'GET /api/v1/api-keys': () => ({ apiKeys: KEYS.map((key) => (key.id === 'key-openai' ? { ...key, isActive } : key)) }),
      'PUT /api/v1/api-keys/key-openai': () => {
        isActive = true;
        return { apiKey: { id: 'key-openai', isActive } };
      },
    });
    expect(words(card('OPENAI'))).toContain('Switched off');
    button('Switch on the key “OpenAI key”', card('OPENAI')).click();
    await until(() => expect(words(card('OPENAI'))).not.toContain('Switched off'));
    expect(requests.filter((one) => one.method === 'PUT')).toHaveLength(1);
  });
});
