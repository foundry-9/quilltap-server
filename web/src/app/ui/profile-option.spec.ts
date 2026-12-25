import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { ProfileOption, type ProfileOptionProfile } from './profile-option';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProfileOption],
  template: `
    <select aria-label="Profile">
      @for (profile of profiles(); track profile.id) {
        <option qtProfileOption [profile]="profile" [label]="label()"></option>
      }
    </select>
  `,
})
class Host {
  readonly profiles = signal<ProfileOptionProfile[]>([]);
  readonly label = signal<string | undefined>(undefined);
}

/** The host with a fresh query cache behind it. */
function mountWithQueries() {
  configureQueryTestBed(createTestQueryClient());
  return mount(Host);
}

async function until(fixture: ComponentFixture<unknown>, done: () => boolean): Promise<void> {
  for (let tries = 0; tries < 50 && !done(); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
    await settle(fixture);
  }
  expect(done()).toBe(true);
}

/**
 * A profile picker's option warns of a missing API key only when the provider
 * requires one: a keyless provider is not "missing" a key.
 */
describe('ProfileOption', () => {
  let requests: ReturnType<typeof routedFetch>['requests'];

  beforeEach(() => {
    const routed = routedFetch({
      'GET /api/v1/providers': {
        providers: [
          { name: 'OPENAI', configRequirements: { requiresApiKey: true } },
          { name: 'OLLAMA', configRequirements: { requiresApiKey: false } },
        ],
      },
    });
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
  });

  function show(profiles: ProfileOptionProfile[], label?: string) {
    const mounted = mountWithQueries();
    mounted.fixture.componentInstance.profiles.set(profiles);
    mounted.fixture.componentInstance.label.set(label);
    mounted.fixture.detectChanges();
    return mounted;
  }

  const option = () => document.querySelector<HTMLOptionElement>('select[aria-label="Profile"] > option')!;
  const loaded = (fixture: ComponentFixture<unknown>) => until(fixture, () => requests.length > 0).then(() => settle(fixture));

  it('warns when a key-requiring provider has no key', async () => {
    const { fixture } = show([{ id: 'p1', name: 'Ottoline', provider: 'OPENAI', modelName: 'gpt-x' }]);
    await loaded(fixture);
    await settle(fixture);
    expect(option().textContent).toBe('Ottoline (OPENAI • gpt-x) ⚠️ No API Key');
  });

  it('does not warn for a keyless provider once the list has loaded', async () => {
    const { fixture } = show([{ id: 'p2', name: 'Barnaby', provider: 'OLLAMA', modelName: 'llama' }]);
    // Until the list answers, an unknown provider is taken to need a key.
    expect(option().textContent).toBe('Barnaby (OLLAMA • llama) ⚠️ No API Key');
    await until(fixture, () => option().textContent === 'Barnaby (OLLAMA • llama)');
  });

  it('does not warn when the profile has a key, and honours a custom label', async () => {
    const { fixture } = show(
      [{ id: 'p3', name: 'Thaddeus', provider: 'OPENAI', modelName: 'gpt-x', apiKey: { id: 'k' } }],
      'Thaddeus [Default]',
    );
    await loaded(fixture);
    expect(option().textContent).toBe('Thaddeus [Default]');
    expect(option().value).toBe('p3');
  });

  it('warns for a provider the list does not know', async () => {
    const { fixture } = show([{ id: 'p4', name: 'Ottoline', provider: 'RETIRED_ENGINE', modelName: 'old-1' }]);
    await loaded(fixture);
    expect(option().textContent).toBe('Ottoline (RETIRED_ENGINE • old-1) ⚠️ No API Key');
  });

  it('is the option itself, so a select holds it and takes its value', async () => {
    const { fixture, element } = show([
      { id: 'p1', name: 'Ottoline', provider: 'OPENAI', modelName: 'gpt-x', apiKey: { id: 'k' } },
      { id: 'p2', name: 'Barnaby', provider: 'OLLAMA', modelName: 'llama' },
    ]);
    await until(fixture, () => !element.textContent?.includes('No API Key'));
    const select = element.querySelector('select')!;
    expect([...select.children].map((child) => child.tagName)).toEqual(['OPTION', 'OPTION']);
    expect([...select.options].map((each) => each.value)).toEqual(['p1', 'p2']);
    select.value = 'p2';
    expect(select.selectedOptions[0].textContent).toBe('Barnaby (OLLAMA • llama)');
    // Every option on the page shares the one read of the provider list.
    expect(requests).toHaveLength(1);
  });
});
