import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { SETTINGS_CARDS, getSettingsCard } from '@/lib/settings/registry';

import { clearBody } from '../../testing/dom';
import { ChatSettingsState } from './chat-settings-state';
import { PersonaBadge } from './persona-badge';
import { SettingsCardBody } from './settings-card-body';
import { SETTINGS_CARD_VIEW_MAP } from './settings-card-map';
import { SETTINGS_CARD_VIEWS } from './settings-card-views';
import { button, fakeTheme, mountSettings } from './spec-harness';
import { ChatSettingsLoaded, WithChatSettings } from './with-chat-settings';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

it('every registered card has a row in the card map, and no other is there; each loads', async () => {
  expect(Object.keys(SETTINGS_CARD_VIEWS).sort()).toEqual(SETTINGS_CARDS.map((card) => card.id).sort());
  for (const [id, load] of Object.entries(SETTINGS_CARD_VIEWS)) {
    expect(typeof (await load()), id).toBe('function');
  }
});

it('a card whose body fails to load says so and can be tried again', async () => {
  @Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p>The barometer reads fair.</p>` })
  class Body {}
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const load = vi.fn().mockRejectedValueOnce(new Error('gone')).mockResolvedValue(Body);
  const bed = await mountSettings(SettingsCardBody, {
    providers: [{ provide: SETTINGS_CARD_VIEW_MAP, useValue: { tags: load } }],
    inputs: { card: getSettingsCard('tags') },
  });
  await bed.until(() => expect(bed.element.textContent).toContain('This card could not be fetched from the server.'));
  button('Retry', bed.element).click();
  await bed.until(() => expect(bed.element.textContent).toContain('The barometer reads fair.'));
});

describe('qt-persona-badge', () => {
  it('names the persona by its picture and describes it in the tooltip', async () => {
    const { element } = await mountSettings(PersonaBadge, { inputs: { persona: 'saquel' } });
    const badge = element.querySelector<HTMLElement>('.qt-settings-persona-badge')!;
    expect(badge.dataset['persona']).toBe('saquel');
    expect(badge.title).toMatch(/^Saquel Ytzama.* — /);
    expect(badge.querySelector('img')?.alt).toMatch(/^Saquel Ytzama/);
  });

  it('follows a theme that renames the persona', async () => {
    const theme = fakeTheme();
    const bed = await mountSettings(PersonaBadge, { theme, inputs: { persona: 'salon' } });
    theme.subsystems.set({ salon: { name: 'The Conservatory' } });
    await bed.until(() => expect(bed.element.querySelector('img')?.alt).toBe('The Conservatory'));
  });
});

describe('qt-with-chat-settings', () => {
  @Component({
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ChatSettingsLoaded, WithChatSettings],
    providers: [ChatSettingsState],
    template: `
      <qt-with-chat-settings [failure]="failure()">
        <ng-template qtChatSettingsLoaded let-settings><p data-testid="row">{{ settings.timezone }}</p></ng-template>
      </qt-with-chat-settings>
    `,
  })
  class Host {
    readonly failure = signal('Failed to load settings');
  }

  it('draws the card once the row has loaded, with any profile failure above it', async () => {
    const bed = await mountSettings(Host, {
      routes: {
        'GET /api/v1/settings/chat': { timezone: 'Europe/Lisbon' },
        'GET /api/v1/image-profiles': () => new Response('{}', { status: 500 }),
      },
    });
    await bed.until(() => expect(bed.element.querySelector('[data-testid="row"]')?.textContent).toBe('Europe/Lisbon'));
    await bed.until(() => expect(bed.element.querySelector('[role="alert"]')?.textContent).toBe('Image profiles could not be loaded'));
  });

  it('says what could not be read', async () => {
    const bed = await mountSettings(Host, {
      routes: { 'GET /api/v1/settings/chat': () => new Response('{}', { status: 500 }) },
    });
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')?.textContent).toBe('Failed to load settings'));
  });
});
