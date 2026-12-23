import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { SETTINGS_CARDS } from '@/lib/settings/registry';
import type { SettingsTabPayload, WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, nextFrame, pressKey } from '../../testing/dom';
import type { RouteAnswer } from '../../testing/query-harness';
import { WorkspaceBackdropRegistry, provideSubsystemBackdropReporter } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { SettingsCardContext } from './settings-card-context';
import { SETTINGS_CARD_VIEW_MAP } from './settings-card-map';
import { SettingsView } from './settings-view';
import { button, mountSettings, type, type SettingsBed } from './spec-harness';

/** A card's body that says what the page told it. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p
    data-testid="body"
    [attr.data-focus]="card.focusCard()"
    [attr.data-provider]="card.focusProvider()"
    [attr.data-kind]="card.focusKind()"
  >{{ card.highlight().join(',') }}</p>`,
})
class Body {
  protected readonly card = inject(SettingsCardContext);
}

const BODIES = Object.fromEntries(
  SETTINGS_CARDS.filter((card) => card.id !== 'taboo').map((card) => [card.id, () => Promise.resolve(Body)]),
);
const OFF_DUTY = { 'GET /api/v1/settings/chat': { conciergeSettings: { enabled: false } } };

describe('SettingsView', () => {
  let bed: SettingsBed<SettingsView>;
  let tab: ReturnType<typeof signal<WorkspaceTab>>;
  let scrolled: Element[];

  async function renderAt(query: string, routes: Record<string, RouteAnswer> = {}) {
    tab = signal<WorkspaceTab>(tabFor(query));
    bed = await mountSettings(SettingsView, {
      routes,
      providers: [
        { provide: SETTINGS_CARD_VIEW_MAP, useValue: BODIES },
        provideSubsystemBackdropReporter(),
        { provide: WorkspaceTabRef, useValue: { id: 't', tab, visible: signal(true) } },
      ],
    });
  }
  const tabFor = (query: string): WorkspaceTab => ({
    id: 't',
    kind: 'settings',
    title: 'Settings',
    payload: Object.fromEntries(new URLSearchParams(query)) as SettingsTabPayload,
  });
  async function goTo(query: string) {
    tab.set(tabFor(query));
    await bed.until(() => undefined);
  }

  const rail = () => bed.element.querySelector<HTMLElement>('nav[aria-label="Settings sections"]')!;
  const railItems = () => [...rail().querySelectorAll('button')].map((one) => one.textContent?.trim());
  const current = () => rail().querySelector('[aria-current="page"]')?.textContent?.trim();
  const card = (id: string) => document.getElementById(id);
  const header = (id: string) => card(id)!.querySelector('button')!;
  const isOpen = (id: string) => header(id).getAttribute('aria-expanded');
  const search = () => bed.element.querySelector<HTMLInputElement>('input[type="search"]')!;
  async function searchFor(text: string) {
    type(search(), text);
    await bed.until(() => undefined);
  }
  async function click(element: HTMLElement) {
    element.click();
    await bed.until(() => undefined);
  }

  beforeEach(() => {
    scrolled = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    localStorage.clear();
  });
  afterEach(async () => {
    // A card scrolls to itself a frame after it opens: let this test's frame
    // pass here, not in the next test's record.
    await nextFrame();
    clearBody();
    vi.unstubAllGlobals();
  });

  it('is titled Settings · The Foundry and lists the ten groups in order', async () => {
    await renderAt('');
    expect(bed.element.querySelector('h1')?.textContent?.trim()).toBe('Settings · The Foundry');
    expect(bed.element.textContent).toContain('Settings — configure and manage every aspect of your Quilltap workspace');
    expect(railItems()).toEqual([
      'Connections', 'Composer & Display', 'Context & Memory', 'Characters & Prompts', 'Images',
      'Games & Tools', 'Moderation', 'Appearance', 'Security', 'Data & Maintenance',
    ]);
  });

  it('opens a group from the rail and from the narrow page’s menu', async () => {
    await renderAt('');
    await click(button('Security', rail()));
    expect(current()).toBe('Security');
    expect(card('encryption-passphrase')).not.toBeNull();

    const menu = bed.element.querySelector('select')!;
    expect(menu.value).toBe('security');
    menu.value = 'images';
    menu.dispatchEvent(new Event('change'));
    await bed.until(() => expect(current()).toBe('Images'));
  });

  it('says so where a card has not been ported', async () => {
    await renderAt('section=taboo');
    expect(card('taboo')?.textContent).toContain('This card (“Taboo”) has not been ported to the Angular app yet.');
  });

  describe('the group of an address that names none', () => {
    it('is Connections with nothing lit, and no strip is drawn', async () => {
      await renderAt('');
      expect(current()).toBe('Connections');
      expect(bed.element.querySelector('.qt-settings-attention')).toBeNull();
    });

    it('is the first lit chip’s, and never moves after (#286)', async () => {
      await renderAt('', OFF_DUTY);
      await bed.until(() => expect(current()).toBe('Moderation'));
      bed.client.setQueryData(['settings', 'chat'], { conciergeSettings: { enabled: true } });
      await bed.until(() => expect(bed.element.querySelector('.qt-settings-attention')).toBeNull());
      expect(current()).toBe('Moderation');
    });

    it('gives way to a group the address names', async () => {
      await renderAt('group=images', OFF_DUTY);
      await bed.until(() => expect(bed.element.querySelector('.qt-settings-attention')).not.toBeNull());
      expect(current()).toBe('Images');
    });
  });

  describe('links', () => {
    it('?section= opens the card’s group and the card, and scrolls to it once', async () => {
      await renderAt('section=avatar-settings');
      await nextFrame();
      expect(current()).toBe('Appearance');
      expect(isOpen('avatar-settings')).toBe('true');
      expect(scrolled).toEqual([card('avatar-settings')]);
    });

    it('lets the reader fold a card a link opened, and open it again (#462)', async () => {
      await renderAt('section=autonomous-rooms');
      for (const state of ['false', 'true', 'false']) {
        await click(header('autonomous-rooms'));
        expect(isOpen('autonomous-rooms')).toBe(state);
      }
    });

    it('bridges the old tabs, alone and with a section', async () => {
      await renderAt('tab=system');
      expect(current()).toBe('Data & Maintenance');
      await goTo('tab=chat&section=taboo');
      expect(current()).toBe('Characters & Prompts');
    });

    it('hands a hosted card, a provider and a kind to the body they are for', async () => {
      await renderAt('section=image-profiles');
      const body = (id: string) => card(id)!.querySelector<HTMLElement>('[data-testid="body"]');
      await bed.until(() => expect(body('providers')?.dataset['focus']).toBe('image-profiles'));
      await goTo('section=providers&provider=OPENAI');
      expect(body('providers')?.dataset['provider']).toBe('OPENAI');
      expect(body('providers')?.dataset['focus']).toBeUndefined();
      await goTo('section=tasks-queue&kind=memory');
      await bed.until(() => expect(body('tasks-queue')?.dataset['kind']).toBe('memory'));
    });

    it('a new address moves the open page and keeps what was open', async () => {
      await renderAt('group=appearance');
      await click(header('tags'));
      await searchFor('dice');
      await goTo('section=avatar-settings');
      expect(search().value).toBe('');
      expect(isOpen('avatar-settings')).toBe('true');
      expect(isOpen('tags')).toBe('true');
    });
  });

  it('puts an advanced card under the divider, folded, and opens those the registry opens', async () => {
    await renderAt('group=moderation');
    expect(bed.element.querySelector('[role="separator"]')?.textContent).toBe('Advanced');
    expect(isOpen('pre-screening')).toBe('false');
    expect(isOpen('uncensored-desk')).toBe('true');
    expect(scrolled).toEqual([]);
  });

  describe('searching', () => {
    it('narrows the rail with counts, opens what matches and marks the word', async () => {
      await renderAt('');
      await searchFor('password');
      expect(railItems()).toEqual(['Security2']);
      expect(isOpen('encryption-passphrase')).toBe('true');
      expect([...card('encryption-passphrase')!.querySelectorAll('mark')].map((mark) => mark.textContent?.toLowerCase())).toContain('password');
      expect(bed.element.querySelector('[aria-live="polite"]')?.textContent).toBe('2 settings match');
      expect(bed.element.querySelector('option')?.textContent).toBe('Security (2)');
    });

    it('a card folded during a search stays folded until the words change', async () => {
      await renderAt('q=password');
      await click(header('encryption-passphrase'));
      expect(isOpen('encryption-passphrase')).toBe('false');
      await searchFor('passphrase');
      expect(isOpen('encryption-passphrase')).toBe('true');
    });

    it('says when nothing matches, and Escape puts the page back as it was', async () => {
      await renderAt('group=appearance');
      await click(header('tags'));
      await searchFor('zzzz');
      expect(bed.element.textContent).toContain('Nothing here answers to that description. Try another word — “password”, “dice”, “censor”.');
      pressKey('Escape', search());
      await bed.until(() => expect(search().value).toBe(''));
      expect(current()).toBe('Appearance');
      expect(isOpen('tags')).toBe('true');
      expect(isOpen('avatar-settings')).toBe('false');
    });

    it('the slash key goes to the search', async () => {
      await renderAt('');
      pressKey('/', document.body);
      expect(document.activeElement).toBe(search());
    });
  });

  describe('the staff lens', () => {
    it('shows one member of staff’s cards, says so, and clears', async () => {
      await renderAt('persona=saquel');
      expect(railItems()).toEqual(['Connections1', 'Security3']);
      expect(card('api-keys')).not.toBeNull();
      expect(bed.element.querySelector('.qt-settings-lens-banner')?.textContent).toContain('Showing only Saquel');
      await click(button('Show everything', bed.element));
      expect(railItems()).toHaveLength(10);
    });

    it('a chip turns its lens on and off', async () => {
      await renderAt('');
      const chip = button('Pascal the Croupier', bed.element);
      await click(chip);
      expect(chip.getAttribute('aria-pressed')).toBe('true');
      expect(current()).toBe('Games & Tools3');
      await click(chip);
      expect(chip.getAttribute('aria-pressed')).toBe('false');
    });
  });

  it('reports the group’s picture, then the lens’s, to the workspace’s one backdrop', async () => {
    await renderAt('group=moderation');
    const reported = () => TestBed.inject(WorkspaceBackdropRegistry).entries()['t']?.url;
    const first = reported();
    expect(first).toBeTruthy();
    await click(button('Pascal the Croupier', bed.element));
    expect(reported()).toBeTruthy();
    expect(reported()).not.toBe(first);
  });

  it('a chip clears the search and the lens and opens the card that fixes it', async () => {
    await renderAt('group=images', OFF_DUTY);
    await bed.until(() => expect(bed.element.querySelector('.qt-settings-attention-chip')).not.toBeNull());
    await searchFor('dice');
    const chip = bed.element.querySelector<HTMLAnchorElement>('.qt-settings-attention-chip')!;
    expect(chip.getAttribute('href')).toBe('/settings?section=on-duty');
    await click(chip);
    expect(search().value).toBe('');
    expect(current()).toBe('Moderation');
    expect(isOpen('on-duty')).toBe('true');
  });
});
