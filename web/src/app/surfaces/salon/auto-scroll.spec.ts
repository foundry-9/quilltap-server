import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoScroll } from './auto-scroll';

/** A scroller of 1000 pixels of lines, seen through a view of 400. jsdom lays nothing out. */
const box = document.createElement('div');
let height = 400;
let lines = 1000;
let following = false;
let still: boolean[] = [];
let resized: () => void = () => {};
const size = (next: number) => {
  height = next;
  resized();
};
const scrollTo = (top: number) => {
  box.scrollTop = top;
  box.dispatchEvent(new Event('scroll'));
};
const fromEnd = () => 1000 - box.scrollTop - height;

@Component({ selector: 'qt-scrolled', changeDetection: ChangeDetectionStrategy.OnPush, template: '', providers: [AutoScroll] })
class Scrolled {
  readonly scroll = inject(AutoScroll);
  constructor() {
    this.scroll.connect({
      container: () => box,
      end: () => null,
      scrollToLastRow: () => {},
      holdStill: (on) => still.push(on),
      messageCount: () => 3,
      loading: () => false,
      responding: () => false,
      followReplies: () => following,
    });
  }
}

function open(): AutoScroll {
  const fixture = TestBed.createComponent(Scrolled);
  TestBed.tick();
  return fixture.componentInstance.scroll;
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperties(box, {
    clientHeight: { configurable: true, get: () => height },
    scrollHeight: { configurable: true, get: () => lines },
    scrollTo: { configurable: true, value: ({ top }: { top: number }) => scrollTo(top) },
  });
  height = 400;
  lines = 1000;
  following = false;
  still = [];
  box.scrollTop = 0;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(report: () => void) {
        resized = report;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('where the transcript is scrolled to', () => {
  it('is the newest line, once the rows have settled', () => {
    const scroll = open();
    vi.advanceTimersByTime(399);
    expect(scroll.settled()).toBe(false);
    vi.advanceTimersByTime(400);
    expect(fromEnd()).toBe(0);
    expect(scroll.initialScrollDone()).toBe(true);
  });

  it('is where a reader scrolls back to while the view is on its way to the end', () => {
    const scroll = open();
    vi.advanceTimersByTime(460);
    expect(fromEnd()).toBe(0);
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -500 }));
    scrollTo(100);
    vi.advanceTimersByTime(1000);
    expect(box.scrollTop).toBe(100);
    expect(scroll.atBottom()).toBe(false);
    expect(scroll.initialScrollDone()).toBe(true);
  });

  it('is where it was for a reader who opens something as a reply ends, and the end for one whose press opens nothing', () => {
    following = true;
    const scroll = open();
    vi.advanceTimersByTime(2000);
    box.dispatchEvent(new MouseEvent('click'));
    lines = 1800;
    scroll.onStreamComplete();
    vi.advanceTimersByTime(1000);
    expect(box.scrollTop).toBe(600);
    expect(scroll.atBottom()).toBe(false);
    // Nor does a row that grows push it away, while it opens.
    expect(still).toEqual([true, false]);

    scrollTo(1400);
    vi.advanceTimersByTime(200);
    box.dispatchEvent(new MouseEvent('click'));
    lines = 1850;
    scroll.onStreamComplete();
    vi.advanceTimersByTime(1000);
    expect(box.scrollTop).toBe(1450);
  });

  it('keeps the end in view when something takes room from it, for a reader who is there', () => {
    open();
    vi.advanceTimersByTime(1000);
    size(353);
    expect(fromEnd()).toBe(0);
    scrollTo(100);
    vi.advanceTimersByTime(200);
    size(300);
    expect(box.scrollTop).toBe(100);
  });

  it('is the end again after a visit to another tab, for a reader who was there, and the same place for one who was not', () => {
    const scroll = open();
    vi.advanceTimersByTime(1000);
    size(0);
    box.scrollTop = 0;
    size(400);
    expect(fromEnd()).toBeLessThanOrEqual(0);
    vi.advanceTimersByTime(1000);
    scrollTo(100);
    // Gone before the check of where the reader is has come.
    size(0);
    box.scrollTop = 0;
    size(400);
    expect(box.scrollTop).toBe(100);
    expect(scroll.atBottom()).toBe(false);
  });
});
