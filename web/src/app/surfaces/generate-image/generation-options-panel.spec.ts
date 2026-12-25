import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, type RouteAnswer } from '../../testing/query-harness';
import { GenerationOptionsPanel } from './generation-options-panel';
import { PROFILE, studioFetch } from './testing';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GenerationOptionsPanel],
  template: `<qt-generation-options-panel [profile]="profile()" [overrides]="overrides()" (overridesChanged)="overrides.set($event)" />`,
})
class Host {
  readonly profile = signal(PROFILE);
  readonly overrides = signal<Record<string, unknown>>({});
}

const SCHEMA = 'GET /api/v1/image-profiles options-schema';

async function show(answer?: RouteAnswer) {
  const served = studioFetch(answer === undefined ? {} : { [SCHEMA]: answer });
  vi.stubGlobal('fetch', served.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  const { fixture, element } = mount(Host);
  const early = element.textContent;
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  return { fixture, element, early, until, host: fixture.componentInstance, ...served };
}

const quality = (element: HTMLElement) => element.querySelector<HTMLSelectElement>('[id$="-pof-quality"]')!;

async function choose(select: HTMLSelectElement, value: string) {
  select.value = value;
  select.dispatchEvent(new Event('change'));
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('GenerationOptionsPanel', () => {
  it("fills the provider's options from the profile, and counts what is changed for this picture", async () => {
    const { element, early, until, host, asked } = await show();
    expect(early).toContain('Consulting the provider\u0027s bill of options…');
    await until(() => expect(quality(element).value).toBe('standard'));
    const query = new URL(asked(SCHEMA)[0].url).searchParams;
    expect([query.get('provider'), query.get('model')]).toEqual(['OPENAI', 'img-a']);
    expect(element.textContent).not.toContain('changed from the profile');

    await choose(quality(element), 'hd');
    await until(() => expect(quality(element).value).toBe('hd'));
    expect(host.overrides()).toEqual({ quality: 'hd' });
    expect(element.querySelector('summary')?.textContent).toContain('1 changed from the profile');
  });

  it('clears an emptied option for this call, and puts the profile\'s settings back', async () => {
    const { element, until, host } = await show();
    await until(() => expect(quality(element)).not.toBeNull());
    await choose(quality(element), '');
    await until(() => expect(host.overrides()).toEqual({ quality: null }));
    expect(quality(element).value).toBe('');

    const restore = [...element.querySelectorAll('button')].find((button) => button.textContent?.trim() === "Restore the profile's settings")!;
    restore.click();
    await until(() => expect(quality(element).value).toBe('standard'));
    expect(host.overrides()).toEqual({});
  });

  it('says when there are no options beyond the prompt', async () => {
    const { element, until } = await show({ optionsSchema: null, loraSupport: null });
    await until(() => expect(element.textContent).toContain('This provider offers no options beyond the prompt.'));
  });

  it('says why the options could not be fetched, and fetches them again', async () => {
    let refused = true;
    const { element, until } = await show(() => {
      if (!refused) return { optionsSchema: null };
      refused = false;
      return new Response('', { status: 502 });
    });
    await until(() =>
      expect(element.querySelector('.qt-alert-error')?.textContent).toContain(
        "The provider's bill of image options could not be fetched (the server did not answer).",
      ),
    );
    element.querySelector<HTMLButtonElement>('.qt-alert-error button')!.click();
    await until(() => expect(element.textContent).toContain('This provider offers no options beyond the prompt.'));
  });

  it("keeps the panel up while another model of the same provider is asked about, and not another provider's", async () => {
    const { element, until, host, fixture } = await show();
    await until(() => expect(quality(element)).not.toBeNull());
    host.profile.set({ ...PROFILE, id: 'p2', modelName: 'img-b' });
    fixture.detectChanges();
    expect(quality(element)).not.toBeNull();
    await until(() => expect(quality(element)).not.toBeNull());
    host.profile.set({ ...PROFILE, id: 'p3', provider: 'GROK' });
    fixture.detectChanges();
    expect(quality(element)).toBeNull();
    expect(element.textContent).toContain('Consulting the provider');
  });
});
