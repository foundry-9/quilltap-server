import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ProviderTile } from './provider-tile';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderTile],
  template: `<qt-provider-tile [provider]="provider()" [size]="size()" />`,
})
class Host {
  readonly provider = signal('GADGETRY');
  readonly size = signal<'small' | 'large'>('small');
}

describe('ProviderTile', () => {
  function render() {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/providers': { providers: [{ name: 'GADGETRY', displayName: 'Gadgetry', abbreviation: 'GDG', type: 'llm' }] },
      }).fetchImpl,
    );
    configureQueryTestBed(createTestQueryClient());
    return mount(Host);
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('draws the provider’s mark on a neutral badge, hidden from assistive technology', async () => {
    const { fixture, element } = render();
    await settle(fixture);

    const tile = element.querySelector<HTMLElement>('[data-provider-tile]');
    expect(tile?.getAttribute('data-provider-tile')).toBe('GADGETRY');
    expect(tile?.getAttribute('aria-hidden')).toBe('true');
    expect([...(tile?.classList ?? [])]).toEqual(
      expect.arrayContaining(['qt-badge-secondary', 'w-8', 'h-8', 'p-1', 'rounded-lg', 'shrink-0']),
    );
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(tile?.querySelector('[data-provider-icon]')?.textContent?.trim()).toBe('GDG');
    });
    const mark = tile?.querySelector('[data-provider-icon]');
    expect(mark?.classList.contains('h-6')).toBe(true);
    expect(mark?.getAttribute('aria-hidden')).toBe('true');
  });

  it('is larger on a provider-selection card', async () => {
    const { fixture, element } = render();
    fixture.componentInstance.size.set('large');
    await settle(fixture);

    const tile = element.querySelector<HTMLElement>('[data-provider-tile]');
    expect(tile?.classList.contains('w-10')).toBe(true);
    expect(tile?.classList.contains('w-8')).toBe(false);
    expect(tile?.querySelector('[data-provider-icon]')?.classList.contains('h-8')).toBe(true);
  });
});
