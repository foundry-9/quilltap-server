import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { PROVIDERS_VIEW_STORAGE_KEY } from '@/lib/settings/provider-groups';

import { clearBody, nextFrame } from '../../../testing/dom';
import { ToastService } from '../../../ui/toast.service';
import { SettingsCardContext } from '../settings-card-context';
import { PROVIDERS_CARD_PARTS_MAP, SETTINGS_CARD_VIEW_MAP } from '../settings-card-map';
import { button, hasButton, mountSettings } from '../spec-harness';
import { ProvidersCard } from './providers-card';
import { ProviderEditors, type ProvidersCardParts } from './providers-parts';

const ROUTES = {
  'GET /api/v1/api-keys': { apiKeys: [{ id: 'k1', provider: 'OPENAI', label: 'Household key' }], count: 1 },
  'GET /api/v1/providers': { providers: [{ name: 'OPENAI', displayName: 'OpenAI' }, { name: 'OLLAMA', displayName: 'Ollama' }] },
  'GET /api/v1/connection-profiles': {
    profiles: [
      { id: 'c1', name: 'Daily', provider: 'OPENAI', apiKeyId: 'k1', modelName: 'model-a' },
      { id: 'c2', name: 'Local', provider: 'OLLAMA', modelName: 'model-b' },
      { id: 'c3', name: 'By hand', provider: 'OPENAI', transport: 'courier' },
    ],
  },
  'GET /api/v1/image-profiles': { profiles: [{ id: 'i1', name: 'Gallery', provider: 'OPENAI', modelName: 'model-c' }] },
  // No provider of its own: it goes under its key's.
  'GET /api/v1/embedding-profiles': { profiles: [{ id: 'e1', name: 'Recall', provider: '', apiKeyId: 'k1' }] },
};

const asked: unknown[][] = [];

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p data-testid="editors"></p>` })
class Editors extends ProviderEditors {
  readonly keyDeleteError = signal<string | null>(null);
  addKey(provider?: string) {
    asked.push(['key', provider]);
  }
  addProfile(kind: string, provider: string) {
    asked.push(['add', kind, provider]);
  }
  editProfile(kind: string, profile: { id: string }) {
    asked.push(['edit', kind, profile.id]);
  }
}

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class RefusedEditors extends Editors {
  override readonly keyDeleteError = signal<string | null>('That key is in use.');
}

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: `<p data-testid="key">{{ apiKey().label }}</p>` })
class KeyCard {
  readonly apiKey = input.required<{ label: string }>();
  readonly editors = input<ProviderEditors | null>(null);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<button type="button" (click)="editors()?.addProfile('image', provider())">Add to {{ displayName() }}</button>`,
})
class AddMenu {
  readonly provider = input.required<string>();
  readonly displayName = input.required<string>();
  readonly editors = input<ProviderEditors | null>(null);
}

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class KindCard {}

const PARTS: ProvidersCardParts = {
  editors: () => Promise.resolve(Editors),
  apiKeyCard: () => Promise.resolve(KeyCard),
  addMenu: () => Promise.resolve(AddMenu),
};
const KIND_CARDS = Object.fromEntries(
  ['api-keys', 'connection-profiles', 'image-profiles', 'embedding-profiles'].map((id) => [id, () => Promise.resolve(KindCard)]),
);

describe('qt-providers-card', () => {
  const context = {
    focusCard: signal<string | null>(null),
    focusProvider: signal<string | null>(null),
    focusKind: signal<string | null>(null),
    highlight: signal<readonly string[]>([]),
  };

  async function render(parts: ProvidersCardParts = PARTS, routes: Record<string, object> = ROUTES) {
    const bed = await mountSettings(ProvidersCard, {
      routes,
      providers: [
        { provide: SettingsCardContext, useValue: context },
        { provide: PROVIDERS_CARD_PARTS_MAP, useValue: parts },
        { provide: SETTINGS_CARD_VIEW_MAP, useValue: KIND_CARDS },
      ],
    });
    await bed.until(() => expect(bed.element.querySelector('#provider-add-heading, .qt-collapsible-card')).not.toBeNull());
    return bed;
  }
  const cards = () => [...document.querySelectorAll<HTMLElement>('.qt-settings-provider-card[data-provider]')];
  const cardOf = (provider: string) => cards().find((card) => card.dataset['provider'] === provider)!;
  const expanded = (provider: string) => cardOf(provider).querySelector('button')?.getAttribute('aria-expanded');

  beforeEach(() => {
    localStorage.clear();
    asked.length = 0;
    context.focusCard.set(null);
    context.focusProvider.set(null);
    Element.prototype.scrollIntoView = () => undefined;
  });
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('gathers keys and profiles under their providers, by name, the Courier last', async () => {
    await render();
    expect(
      cards().map((card) => [
        card.querySelector('.qt-settings-provider-card-title')?.textContent,
        card.querySelector('.qt-settings-provider-card-summary')?.textContent,
      ]),
    ).toEqual([
      ['Ollama', '0 keys · 1 profile'],
      ['OpenAI', '1 key · 3 profiles'],
      ['The Courier', 'carried by hand · 1 profile'],
    ]);
  });

  it('lists a provider’s profiles by kind', async () => {
    const bed = await render();
    cardOf('OPENAI').querySelector('button')!.click();
    await bed.until(() => expect(expanded('OPENAI')).toBe('true'));
    const rows = [...cardOf('OPENAI').querySelectorAll<HTMLElement>('.qt-settings-provider-profile-row')];
    expect(rows.map((row) => [row.dataset['kind'], row.querySelector('.truncate')?.textContent])).toEqual([
      ['connection', 'Daily'],
      ['image', 'Gallery'],
      ['embedding', 'Recall'],
    ]);
  });

  it('hands the work to the parts', async () => {
    const bed = await render({ ...PARTS, editors: () => Promise.resolve(RefusedEditors) });
    await bed.until(() => expect(bed.element.textContent).toContain('That key is in use.'));
    cardOf('OPENAI').querySelector('button')!.click();
    await bed.until(() => expect(cardOf('OPENAI').querySelector('[data-testid="key"]')?.textContent).toBe('Household key'));
    button('Add to OpenAI').click();
    cardOf('OPENAI').querySelectorAll<HTMLElement>('.qt-settings-provider-profile-row')[1]!.click();
    button('Add an API key').click();
    await bed.until(() => expect(asked).toEqual([['add', 'image', 'OPENAI'], ['edit', 'image', 'i1'], ['key', undefined]]));
  });

  it('keeps a press made before the editors have come', async () => {
    let arrive: (component: typeof Editors) => void = () => undefined;
    const bed = await render({ ...PARTS, editors: () => new Promise((resolve) => (arrive = resolve)) });
    button('Add an API key').click();
    expect(asked).toEqual([]);
    arrive(Editors);
    await bed.until(() => expect(asked).toEqual([['key', undefined]]));
  });

  it('says so when the editors cannot be fetched', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bed = await render({ ...PARTS, editors: () => Promise.reject(new Error('gone')) });
    await bed.until(() =>
      expect(TestBed.inject(ToastService).toasts().map((toast) => toast.message)).toEqual([
        'The profile and key editors could not be fetched from the server.',
      ]),
    );
    vi.restoreAllMocks();
  });

  it('a chip’s provider opens its card, whether or not the view is already up (#287)', async () => {
    const bed = await render();
    expect(expanded('OPENAI')).toBe('false');
    context.focusProvider.set('OPENAI');
    await bed.until(() => expect(expanded('OPENAI')).toBe('true'));
    await nextFrame();
    expect(expanded('OLLAMA')).toBe('false');
  });

  it('says so when a list could not be read, and tries again', async () => {
    let up = false;
    const bed = await render(PARTS, {
      ...ROUTES,
      'GET /api/v1/api-keys': () => (up ? { apiKeys: [], count: 0 } : new Response('{}', { status: 500 })),
    });
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')).not.toBeNull());
    up = true;
    button('Retry').click();
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')).toBeNull());
  });

  it('invites a first key when there is no provider', async () => {
    const bed = await render(PARTS, {});
    expect(bed.element.textContent).toContain('No providers yet. Add a key, or let the Setup Wizard walk you through it.');
  });

  it('remembers By kind, and draws the four kind cards', async () => {
    const bed = await render();
    button('By kind').click();
    await bed.until(() => expect(bed.element.querySelectorAll('.qt-collapsible-card')).toHaveLength(4));
    expect(localStorage.getItem(PROVIDERS_VIEW_STORAGE_KEY)).toBe('kind');
    expect(button('By kind').getAttribute('aria-pressed')).toBe('true');
    expect(hasButton('Add an API key')).toBe(false);
  });

  it('a link to a kind card wins over the stored view until the reader chooses, and a new one wins again', async () => {
    context.focusCard.set('image-profiles');
    const bed = await render();
    const open = (id: string) => document.getElementById(id)?.querySelector('button')?.getAttribute('aria-expanded');
    expect(open('image-profiles')).toBe('true');
    expect(open('api-keys')).toBe('false');
    button('By provider').click();
    await bed.until(() => expect(cards().length).toBeGreaterThan(0));
    context.focusCard.set('api-keys');
    await bed.until(() => expect(open('api-keys')).toBe('true'));
  });
});
