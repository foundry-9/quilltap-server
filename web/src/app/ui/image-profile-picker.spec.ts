import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { ImageProfilePicker } from './image-profile-picker';

// Mirrors `__tests__/unit/components/image-profiles/image-profile-picker-default.test.tsx`.

const PROVIDERS = [
  { name: 'ACME_PAINT', displayName: 'Acme Paint', abbreviation: 'ACM', configRequirements: { requiresApiKey: true } },
  { name: 'EASEL', displayName: 'Easel', abbreviation: 'EAS', configRequirements: { requiresApiKey: false } },
];

const row = (id: string, provider: string, isDefault: boolean, key: 'none' | 'gone' | 'present') => ({
  id,
  name: `Profile ${id}`,
  provider,
  modelName: 'paint-1',
  isDefault,
  parameters: {},
  ...(key === 'none' ? {} : { apiKeyId: `key-${id}` }),
  apiKey: key === 'present' ? { id: `key-${id}`, label: 'Key', provider } : null,
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageProfilePicker],
  template: `<qt-image-profile-picker
    [value]="value()"
    [characterId]="characterId()"
    [preselectDefault]="preselect()"
    (chosen)="choose($event)"
  />`,
})
class Host {
  readonly value = signal<string | null>(null);
  readonly characterId = signal<string | undefined>(undefined);
  readonly preselect = signal(true);
  readonly chosen: Array<string | null> = [];
  protected choose(id: string | null): void {
    this.chosen.push(id);
    this.value.set(id);
  }
}

async function show(profiles: unknown, before: (host: Host) => void = () => {}) {
  const served = routedFetch({
    'GET /api/v1/image-profiles': profiles as object,
    'GET /api/v1/image-profiles?sortByCharacter=char-1': profiles as object,
    'GET /api/v1/providers': { providers: PROVIDERS },
  });
  vi.stubGlobal('fetch', served.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  const { fixture, element } = mount(Host);
  before(fixture.componentInstance);
  await vi.waitFor(async () => {
    await settle(fixture);
    expect(served.requests.some((request) => request.url === '/api/v1/providers')).toBe(true);
    expect(element.querySelector('select')).not.toBeNull();
  });
  await settle(fixture);
  return { fixture, element, host: fixture.componentInstance, ...served };
}

const select = (element: HTMLElement) => element.querySelector('select') as HTMLSelectElement;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ImageProfilePicker preselection', () => {
  it.each([
    ['a default with a key', [row('a', 'ACME_PAINT', false, 'present'), row('b', 'ACME_PAINT', true, 'present')], ['b']],
    ['no default without a key whose provider needs one', [row('a', 'ACME_PAINT', true, 'none')], []],
    ['no default whose key row is gone', [row('a', 'ACME_PAINT', true, 'gone')], []],
    ['a default with a key whose provider the list does not know', [row('a', 'GONE_PAINT', true, 'present')], ['a']],
    ['no default without a key whose provider the list does not know', [row('a', 'GONE_PAINT', true, 'none')], []],
    ['a default without a key whose provider needs none', [row('a', 'EASEL', true, 'none')], ['a']],
    ['nothing when no profile is marked default', [row('a', 'EASEL', false, 'present')], []],
  ])('selects %s', async (_what, profiles, expected) => {
    const { host } = await show({ profiles });
    expect(host.chosen).toEqual(expected);
  });

  it('chooses once: "No image generation" afterwards stands', async () => {
    const { element, fixture, host } = await show({ profiles: [row('a', 'EASEL', true, 'none')] });
    expect(select(element).value).toBe('a');
    select(element).value = '';
    select(element).dispatchEvent(new Event('change'));
    await settle(fixture);
    expect(host.chosen).toEqual(['a', null]);
    expect(select(element).value).toBe('');
  });

  it('leaves an empty value alone unless asked', async () => {
    const { host } = await show({ profiles: [row('a', 'EASEL', true, 'none')] }, (h) => h.preselect.set(false));
    expect(host.chosen).toEqual([]);
  });
});

describe('ImageProfilePicker', () => {
  it('names each profile with its model and marks, and shows the chosen one below', async () => {
    const { element } = await show({ profiles: [row('a', 'EASEL', true, 'none'), row('b', 'ACME_PAINT', false, 'none')] });
    expect(select(element).getAttribute('aria-label')).toBe('Image profile');
    expect([...select(element).options].map((option) => option.textContent)).toEqual([
      'No image generation',
      'Profile a (paint-1) [Default]',
      'Profile b (paint-1) ⚠️ No API Key',
    ]);
    const card = element.querySelector('.qt-border-info');
    expect([...card!.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Profile a', 'paint-1']);
  });

  it('says when there is no profile', async () => {
    const { element } = await show({ profiles: [] });
    expect(element.textContent).toContain('No image profiles available. Create one in Settings first.');
  });

  it('says why the list could not be read, and not that it is empty', async () => {
    const { element } = await show(() => new Response('{}', { status: 500 }));
    expect(element.querySelector('.qt-text-destructive')?.textContent).toContain('Request to /api/v1/image-profiles failed: 500');
    expect(element.textContent).not.toContain('No image profiles available');
  });

  it("asks for the character's profiles first when it is given one", async () => {
    const { requests } = await show({ profiles: [] }, (host) => host.characterId.set('char-1'));
    expect(requests.map((request) => request.url)).toContain('/api/v1/image-profiles?sortByCharacter=char-1');
  });
});
