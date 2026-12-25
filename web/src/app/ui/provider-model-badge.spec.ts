import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../testing/query-harness';
import { ProviderModelBadge } from './provider-model-badge';
import { TooltipContent } from './tooltip';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderModelBadge, TooltipContent],
  template: `
    <qt-provider-model-badge
      data-testid="plain"
      [provider]="provider()"
      [modelName]="modelName()"
      [size]="size()"
      [title]="title()"
      [wrap]="wrap()"
      [tooltip]="tooltip()"
    />
    @if (structured()) {
      <qt-provider-model-badge data-testid="structured" [provider]="provider()" [modelName]="modelName()" size="sm" wrap>
        <ng-template qtTooltipContent>
          <span class="qt-tooltip-body"><span class="qt-tooltip-title block">Night Desk</span></span>
        </ng-template>
      </qt-provider-model-badge>
    }
    <qt-provider-model-badge data-testid="titled" provider="GADGETRY" modelName="gadget-2" title="Asked first" />
  `,
})
class Host {
  readonly provider = signal<string | null | undefined>('WIDGETWORKS');
  readonly modelName = signal<string | null | undefined>('widget-9');
  readonly size = signal<'xs' | 'sm'>('xs');
  readonly title = signal<string | undefined>(undefined);
  readonly wrap = signal(false);
  readonly tooltip = signal<string | undefined>(undefined);
  readonly structured = signal(false);
}

const host = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
const badge = (id = 'plain') => host(id).querySelector<HTMLElement>('span.qt-text-secondary');

function hover(anchor: Element): void {
  anchor.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
}

describe('ProviderModelBadge', () => {
  beforeEach(() => {
    // The mark inside reads the provider catalogue; an empty one leaves the abbreviation tile.
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/providers': { providers: [] } }).fetchImpl);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearBody();
  });

  async function show(setup: (host: Host) => void = () => {}) {
    configureQueryTestBed(createTestQueryClient());
    const mounted = mount(Host);
    setup(mounted.fixture.componentInstance);
    await settle(mounted.fixture);
    return mounted;
  }

  it('draws the provider mark and the model name, with a native title', async () => {
    await show();
    const drawn = badge()!;
    expect(drawn.className).toBe('inline-flex items-center gap-1 qt-text-secondary text-[10px]');
    expect(drawn.getAttribute('title')).toBe('WIDGETWORKS: widget-9');
    const mark = drawn.querySelector('[data-provider-icon="WIDGETWORKS"]')!;
    expect(mark.classList.contains('h-3')).toBe(true);
    expect(mark.classList.contains('w-3')).toBe(true);
    expect(mark.classList.contains('shrink-0')).toBe(false);
    const name = drawn.querySelector('span.truncate')!;
    expect(name.className).toBe('truncate max-w-[8rem]');
    expect(name.textContent).toBe('widget-9');
    expect(host('plain').querySelector('qt-tooltip')).toBeNull();
  });

  it('draws nothing without a provider', async () => {
    const { fixture } = await show((it) => it.provider.set(null));
    expect(host('plain').textContent?.trim()).toBe('');
    expect(host('plain').querySelector('span')).toBeNull();

    fixture.componentInstance.provider.set(undefined);
    await settle(fixture);
    expect(host('plain').querySelector('span')).toBeNull();

    fixture.componentInstance.provider.set('');
    fixture.componentInstance.tooltip.set('Night Desk');
    await settle(fixture);
    expect(host('plain').querySelector('span, qt-tooltip')).toBeNull();
  });

  it('draws the mark alone and says "unknown" in the title when there is no model name', async () => {
    await show((it) => it.modelName.set(null));
    const drawn = badge()!;
    expect(drawn.getAttribute('title')).toBe('WIDGETWORKS: unknown');
    expect(drawn.querySelector('span.truncate')).toBeNull();
    expect(drawn.querySelector('[data-provider-icon="WIDGETWORKS"]')).not.toBeNull();
  });

  it('is larger at the sm size', async () => {
    await show((it) => it.size.set('sm'));
    const drawn = badge()!;
    expect(drawn.className).toBe('inline-flex items-center gap-1 qt-text-secondary text-xs');
    const mark = drawn.querySelector('[data-provider-icon]')!;
    expect(mark.classList.contains('h-3.5')).toBe(true);
    expect(mark.classList.contains('w-3.5')).toBe(true);
  });

  it('takes a title in place of the default, bound or written plainly, and keeps it off its own element', async () => {
    await show((it) => it.title.set('Asked second'));
    expect(badge()!.getAttribute('title')).toBe('Asked second');
    expect(badge('titled')!.getAttribute('title')).toBe('Asked first');
    expect(host('titled').hasAttribute('title')).toBe(false);
  });

  it('wraps the name in a full-width row when asked to', async () => {
    await show((it) => it.wrap.set(true));
    const drawn = badge()!;
    expect(drawn.className).toBe('qt-model-badge-wrap qt-text-secondary text-[10px]');
    expect(drawn.getAttribute('title')).toBe('WIDGETWORKS: widget-9');
    expect(drawn.querySelector('[data-provider-icon]')!.classList.contains('shrink-0')).toBe(true);
    const name = drawn.querySelector('.qt-model-badge-wrap-name')!;
    expect(name.className).toBe('qt-model-badge-wrap-name');
    expect(name.textContent).toBe('widget-9');
    expect(drawn.querySelector('.truncate')).toBeNull();
  });

  it('with a tooltip, sits in a tooltip anchor and sets no native title', async () => {
    const { fixture } = await show((it) => {
      it.tooltip.set('Night Desk');
      it.title.set('Asked second');
    });
    vi.useFakeTimers();
    const anchor = host('plain').querySelector('qt-tooltip')!;
    expect(anchor.classList.contains('qt-tooltip-anchor')).toBe(true);
    expect(anchor.classList.contains('qt-model-badge-wrap-anchor')).toBe(false);
    const drawn = anchor.querySelector('span.qt-text-secondary')!;
    expect(drawn.hasAttribute('title')).toBe(false);
    expect(drawn.textContent).toContain('widget-9');

    hover(anchor);
    vi.advanceTimersByTime(250);
    fixture.detectChanges();
    expect(document.querySelector('.qt-tooltip[role="tooltip"]')!.textContent).toBe('Night Desk');
  });

  it('with a structured tooltip, shows the caller’s markup in the bubble', async () => {
    const { fixture } = await show((it) => it.structured.set(true));
    vi.useFakeTimers();
    const anchor = host('structured').querySelector('qt-tooltip')!;
    // The wrapping badge's anchor is a row too.
    expect(anchor.classList.contains('qt-model-badge-wrap-anchor')).toBe(true);
    const drawn = anchor.querySelector('span.qt-model-badge-wrap')!;
    expect(drawn.className).toBe('qt-model-badge-wrap qt-text-secondary text-xs');
    expect(drawn.hasAttribute('title')).toBe(false);
    expect(document.querySelector('.qt-tooltip-body')).toBeNull();

    hover(anchor);
    vi.advanceTimersByTime(250);
    fixture.detectChanges();
    const bubble = document.querySelector('.qt-tooltip[role="tooltip"]')!;
    expect(bubble.querySelector('.qt-tooltip-body .qt-tooltip-title')!.textContent).toBe('Night Desk');
  });
});
