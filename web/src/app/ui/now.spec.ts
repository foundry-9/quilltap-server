import { ChangeDetectionStrategy, Component, EnvironmentInjector, createEnvironmentInjector, signal, type Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, mount } from '../testing/dom';
import { DAY_GRANULARITY_MS, __resetNowTickersForTests, now } from './now';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<span>{{ minutesAgo() }}m ago</span>`,
})
class Stamp {
  private readonly now = now(60_000);
  private readonly createdAt = Date.now();
  protected minutesAgo(): number {
    return Math.floor((this.now() - this.createdAt) / 60_000);
  }
}

describe('now', () => {
  let setTimeoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    __resetNowTickersForTests();
    vi.useFakeTimers();
    // A round minute boundary, so "next boundary" arithmetic is easy to read.
    vi.setSystemTime(new Date('2026-08-26T12:00:00.000Z'));
    setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
  });

  afterEach(() => {
    clearBody();
    setTimeoutSpy.mockRestore();
    __resetNowTickersForTests();
    vi.useRealTimers();
  });

  /** One caller, with an injector of its own so it can leave on its own. */
  function caller(granularityMs?: number, enabled?: boolean | (() => boolean)) {
    const injector = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
    const value: Signal<number> = injector.runInContext(() => now(granularityMs, enabled));
    return { value, destroy: () => injector.destroy() };
  }

  it('returns the current time', () => {
    expect(caller(60_000).value()).toBe(Date.parse('2026-08-26T12:00:00.000Z'));
  });

  it('ticks by the minute unless told otherwise', () => {
    const { value } = caller();
    vi.advanceTimersByTime(59_000);
    expect(value()).toBe(Date.parse('2026-08-26T12:00:00.000Z'));
    vi.advanceTimersByTime(1_001);
    expect(value()).toBe(Date.parse('2026-08-26T12:01:00.001Z'));
  });

  it('does not change between ticks', () => {
    const { value } = caller(60_000);
    const first = value();
    vi.advanceTimersByTime(30_000);
    expect(value()).toBe(first);
  });

  it('advances on the granularity boundary', () => {
    const { value } = caller(60_000);
    vi.advanceTimersByTime(60_001);
    expect(value()).toBe(Date.parse('2026-08-26T12:01:00.001Z'));
  });

  it('aligns the first tick to the boundary, not to mount time', () => {
    vi.setSystemTime(new Date('2026-08-26T12:00:40.000Z'));
    const { value } = caller(60_000);
    const mounted = value();

    // 19 s later is still inside the same minute.
    vi.advanceTimersByTime(19_000);
    expect(value()).toBe(mounted);

    // Crossing 12:01:00 fires it: 20 s after mount, not 60.
    vi.advanceTimersByTime(1_001);
    expect(value()).toBeGreaterThan(mounted);
  });

  it('shares one timer across every subscriber of a granularity', () => {
    const before = setTimeoutSpy.mock.calls.length;
    const a = caller(60_000);
    const b = caller(60_000);
    const c = caller(60_000);

    // One scheduling call for the shared ticker, not one per caller.
    expect(setTimeoutSpy.mock.calls.length - before).toBe(1);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(60_001);
    expect(a.value()).toBe(b.value());
    expect(b.value()).toBe(c.value());
  });

  it('stops ticking once the last subscriber is destroyed', () => {
    const { destroy } = caller(60_000);
    destroy();
    const after = setTimeoutSpy.mock.calls.length;
    vi.advanceTimersByTime(180_000);
    expect(setTimeoutSpy.mock.calls.length).toBe(after);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps ticking for those who remain when one subscriber leaves', () => {
    const leaving = caller(60_000);
    const staying = caller(60_000);
    leaving.destroy();
    const frozen = leaving.value();
    vi.advanceTimersByTime(60_001);
    expect(staying.value()).toBe(Date.parse('2026-08-26T12:01:00.001Z'));
    expect(leaving.value()).toBe(frozen);
  });

  it('keeps separate granularities on separate timers', () => {
    const seconds = caller(1_000);
    const minutes = caller(60_000);
    const secondsStart = seconds.value();
    const minutesStart = minutes.value();

    vi.advanceTimersByTime(1_001);
    expect(seconds.value()).toBeGreaterThan(secondsStart);
    expect(minutes.value()).toBe(minutesStart);
  });

  it('ticks day granularity at local midnight', () => {
    const { value } = caller(DAY_GRANULARITY_MS);
    const start = value();
    const midnight = new Date(start);
    midnight.setHours(24, 0, 0, 0);
    const untilMidnight = midnight.getTime() - start;

    vi.advanceTimersByTime(untilMidnight - 1_000);
    expect(value()).toBe(start);

    vi.advanceTimersByTime(1_010);
    expect(value()).toBeGreaterThan(start);
  });

  it('does not subscribe at all when disabled', () => {
    const before = setTimeoutSpy.mock.calls.length;
    const { value } = caller(1_000, false);
    expect(setTimeoutSpy.mock.calls.length).toBe(before);

    const frozen = value();
    vi.advanceTimersByTime(10_000);
    expect(value()).toBe(frozen);
  });

  it('follows a signal that turns the tick on and off', () => {
    const enabled = signal(false);
    const { value } = caller(1_000, enabled);
    const frozen = value();
    vi.advanceTimersByTime(5_000);
    expect(value()).toBe(frozen);

    enabled.set(true);
    TestBed.tick();
    // Back in step at once, then ticking.
    expect(value()).toBe(frozen + 5_000);
    vi.advanceTimersByTime(1_001);
    expect(value()).toBe(frozen + 6_001);

    enabled.set(false);
    TestBed.tick();
    vi.advanceTimersByTime(5_000);
    expect(value()).toBe(frozen + 6_001);
  });

  it('redraws a relative time when the minute turns', () => {
    const { fixture, element } = mount(Stamp);
    expect(element.textContent).toContain('0m ago');
    vi.advanceTimersByTime(60_001);
    fixture.detectChanges();
    expect(element.textContent).toContain('1m ago');
  });
});
