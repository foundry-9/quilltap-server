import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { ProgressBar, type ProgressSegment } from './progress-bar';

const SEGMENTS: ProgressSegment[] = [
  { key: 'a', label: 'Alpha', estimatedDurationMs: 1000 },
  { key: 'b', label: 'Beta', estimatedDurationMs: 4000 },
  { key: 'c', label: 'Gamma', estimatedDurationMs: 1000 },
];

const START = 1_800_000_000_000;

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProgressBar],
  template: `
    @if (shown()) {
      <qt-progress-bar
        class="mt-2"
        [segments]="segments"
        [currentKey]="currentKey()"
        [startedAt]="startedAt()"
        [indeterminate]="indeterminate()"
        [hideLabels]="hideLabels()"
      />
    }
  `,
})
class Host {
  readonly segments = SEGMENTS;
  readonly shown = signal(true);
  readonly currentKey = signal<string | null>('b');
  readonly startedAt = signal<number | null>(START);
  readonly indeterminate = signal(false);
  readonly hideLabels = signal(false);
}

describe('ProgressBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
  });

  async function render(set: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    set(mounted.fixture.componentInstance);
    mounted.fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    const { element, fixture } = mounted;
    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      fixture.detectChanges();
    };
    return {
      ...mounted,
      host: fixture.componentInstance,
      advance,
      bar: () => element.querySelector<HTMLElement>('qt-progress-bar')!,
      fills: () => [...element.querySelectorAll<HTMLElement>('.qt-progress-fill')],
      widths: () => [...element.querySelectorAll<HTMLElement>('.qt-progress-fill')].map((fill) => fill.style.width),
      labels: () => [...element.querySelectorAll<HTMLElement>('.flex.gap-2 > span')],
      elapsed: () => element.querySelector<HTMLElement>('.tabular-nums'),
    };
  }

  it('draws one titled segment per phase in a column with the labels under it', async () => {
    const { bar, labels, elapsed } = await render();
    expect([...bar().classList].sort()).toEqual(['flex', 'flex-col', 'gap-2', 'mt-2']);
    const track = bar().firstElementChild!;
    expect(track.className).toBe('flex gap-1');
    const segments = [...track.children];
    expect(segments.map((segment) => segment.className)).toEqual(['qt-progress flex-1', 'qt-progress flex-1', 'qt-progress flex-1']);
    expect(segments.map((segment) => segment.getAttribute('title'))).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(labels().map((label) => label.textContent)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(labels()[0].parentElement!.parentElement!.className).toBe('flex justify-between');
    expect(elapsed()!.className).toBe('text-[10px] qt-text-secondary tabular-nums');
  });

  it('starts empty and fills in on the first tick', async () => {
    const { widths, advance } = await render();
    expect(widths()).toEqual(['0%', '0%', '0%']);
    await advance(500);
    expect(widths()).toEqual(['100%', '12.5%', '0%']);
  });

  it('marks done, active and idle segments, in the bar and in the labels', async () => {
    const { fills, labels } = await render();
    expect(fills().map((fill) => [...fill.classList].sort())).toEqual([
      ['qt-progress-fill', 'qt-progress-fill-success'],
      ['qt-progress-fill'],
      ['qt-progress-fill', 'qt-progress-fill-idle'],
    ]);
    expect(labels().map((label) => [...label.classList].sort())).toEqual([
      ['qt-text-success', 'text-[10px]'],
      ['font-medium', 'qt-text-brand', 'text-[10px]'],
      ['qt-text-secondary', 'text-[10px]'],
    ]);
  });

  it('holds the active segment at 90% however long the phase runs', async () => {
    const { widths, advance } = await render();
    await advance(2000);
    expect(widths()[1]).toBe('50%');
    await advance(60_000);
    expect(widths()).toEqual(['100%', '90%', '0%']);
  });

  it('fills a segment from when it became current, not from when the bar mounted', async () => {
    const { fixture, host, widths, advance } = await render();
    await advance(3000);
    host.currentKey.set('c');
    fixture.detectChanges();
    await advance(500);
    expect(widths()).toEqual(['100%', '100%', '50%']);
  });

  it('fills everything once finished', async () => {
    const { fixture, host, widths, fills, labels, advance } = await render();
    await advance(1000);
    host.currentKey.set(null);
    fixture.detectChanges();
    await advance(500);
    expect(widths()).toEqual(['100%', '100%', '100%']);
    fills().forEach((fill) => expect(fill.classList.contains('qt-progress-fill-success')).toBe(true));
    labels().forEach((label) => expect(label.classList.contains('qt-text-success')).toBe(true));
  });

  it('stays empty and shows no timer before anything has begun', async () => {
    const { widths, fills, elapsed, advance } = await render((host) => {
      host.currentKey.set(null);
      host.startedAt.set(null);
    });
    await advance(1500);
    expect(widths()).toEqual(['0%', '0%', '0%']);
    fills().forEach((fill) => expect(fill.classList.contains('qt-progress-fill-idle')).toBe(true));
    expect(elapsed()).toBeNull();
  });

  it('slides the first segment, with no width, while indeterminate', async () => {
    const { fills, widths, advance } = await render((host) => {
      host.currentKey.set(null);
      host.startedAt.set(null);
      host.indeterminate.set(true);
    });
    await advance(500);
    expect([...fills()[0].classList].sort()).toEqual(['qt-progress-fill', 'qt-progress-indeterminate']);
    expect(widths()).toEqual(['', '0%', '0%']);
    expect([...fills()[1].classList].sort()).toEqual(['qt-progress-fill', 'qt-progress-fill-idle']);
  });

  it('counts the time since the start, in seconds and then minutes', async () => {
    const { elapsed, advance } = await render();
    expect(elapsed()!.textContent).toBe('0s');
    await advance(5000);
    expect(elapsed()!.textContent).toBe('5s');
    await advance(60_000);
    expect(elapsed()!.textContent).toBe('1m 5s');
  });

  it('hides the labels and the timer for a bar in a tight row', async () => {
    const { bar } = await render((host) => host.hideLabels.set(true));
    expect(bar().childElementCount).toBe(1);
    expect(bar().querySelector('span')).toBeNull();
  });

  it('stops its clock when it is taken away', async () => {
    const { fixture, host } = await render();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    host.shown.set(false);
    fixture.detectChanges();
    expect(vi.getTimerCount()).toBe(0);
  });
});
