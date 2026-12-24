import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AutoScroll } from './auto-scroll';

/** jsdom lays nothing out, so this does: rows one under another, a reply under them, and a view on them. */
let box: HTMLElement;
let sizes: number[];
let tail: number;
const tailBox = document.createElement('div');
tailBox.getBoundingClientRect = () => ({ height: tail }) as DOMRect;
let view: { height: number; width: number };
let top: number;
let written: number;
let resized: () => void;

const content = () => sizes.reduce((sum, size) => sum + size, 0) + tail;
const end = () => Math.max(0, content() - view.height);
const fromEnd = () => end() - box.scrollTop;
const starts = () => sizes.map((_, index) => sizes.slice(0, index).reduce((sum, size) => sum + size, 0));
/** Rows that go by another key than their number. */
let renamed: Record<number, string>;
const placed = () => sizes.map((size, index) => ({ key: renamed[index] ?? `row-${index}`, start: starts()[index]!, size }));
/** How far down the view a row begins. */
const rowAt = (index: number) => starts()[index]! - box.scrollTop;
/** What a browser does with a wheel, a drag or a key: move, then say so. */
const personScrolls = (to: number) => {
  top = Math.min(Math.max(0, to), end());
  box.dispatchEvent(new Event('scroll'));
};

const responding = signal(false);
const follow = signal(false);
const count = signal(3);
const loading = signal(false);
let newestIsNote = false;
let drawn = true;
let newestOwn: string | undefined;

@Component({ selector: 'qt-scrolled', changeDetection: ChangeDetectionStrategy.OnPush, template: '', providers: [AutoScroll] })
class Scrolled {
  readonly scroll = inject(AutoScroll);
  constructor() {
    this.scroll.connect({
      container: () => box,
      tail: () => tailBox,
      rowsBetween: (from, to) => placed().filter((row) => row.start + row.size > from && row.start < to),
      rowOf: (key) => placed().find((row) => row.key === key),
      messageCount: count,
      newestOwn: () => newestOwn,
      newestIsNote: () => newestIsNote,
      drawn: () => drawn,
      loading,
      responding,
      followReplies: follow,
    });
  }
}

let scroll: AutoScroll;
/** Something changes size, and the layout that follows is told of. */
const change = (what: () => void) => {
  what();
  top = Math.min(top, end());
  scroll.keep();
};
function open(settle = true): AutoScroll {
  scroll = TestBed.createComponent(Scrolled).componentInstance.scroll;
  TestBed.tick();
  scroll.keep();
  if (settle) vi.advanceTimersByTime(1000);
  return scroll;
}

beforeEach(() => {
  vi.useFakeTimers();
  box = document.createElement('div');
  sizes = [100, 300, 200, 100, 300];
  tail = 0;
  renamed = {};
  view = { height: 400, width: 800 };
  top = 0;
  written = 0;
  responding.set(false);
  follow.set(false);
  count.set(3);
  loading.set(false);
  newestIsNote = false;
  drawn = true;
  newestOwn = undefined;
  Object.defineProperties(box, {
    clientHeight: { get: () => view.height },
    clientWidth: { get: () => view.width },
    scrollHeight: { get: () => Math.max(content(), view.height) },
    scrollTop: {
      get: () => top,
      set: (to: number) => {
        written += 1;
        top = Math.min(Math.max(0, to), end());
      },
    },
  });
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

describe('a chat being opened', () => {
  it('is at its newest line from the first, and has settled a moment later', () => {
    open(false);
    expect(fromEnd()).toBe(0);
    vi.advanceTimersByTime(399);
    expect(scroll.settled()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(scroll.settled()).toBe(true);
    TestBed.tick();
    expect(scroll.initialScrollDone()).toBe(false);
    vi.advanceTimersByTime(300);
    expect(scroll.initialScrollDone()).toBe(true);
  });

  it.each<[string, () => void]>([
    ['the wheel', () => box.dispatchEvent(new WheelEvent('wheel', { deltaY: -500 }))],
    ['a finger', () => box.dispatchEvent(new Event('touchmove'))],
    ['Page Up', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))],
    ['Home', () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))],
  ])('lets a reader go who scrolls back with %s before it has settled', (_, gesture) => {
    open(false);
    vi.advanceTimersByTime(100);
    gesture();
    // The rows change before the scroll shows: it is not undone.
    const writes = written;
    change(() => (sizes[4] = 500));
    expect(written).toBe(writes);
    personScrolls(100);
    vi.advanceTimersByTime(2000);
    change(() => (sizes[4] = 700));
    expect(box.scrollTop).toBe(100);
    expect(scroll.atBottom()).toBe(false);
    expect(scroll.initialScrollDone()).toBe(true);
  });

  it('goes on to the end when a gesture came to nothing', () => {
    open();
    box.dispatchEvent(new WheelEvent('wheel', { deltaY: -500 }));
    change(() => (sizes[4] = 500));
    expect(fromEnd()).toBe(200);
    vi.advanceTimersByTime(200);
    expect(fromEnd()).toBe(0);
  });
});

describe('a reader at the end stays there', () => {
  it.each<[string, () => void]>([
    ['the words of a row above arrive', () => (sizes[1] = 900)],
    ['the words of the last row arrive', () => (sizes[4] = 900)],
    ['a row above shrinks', () => (sizes[1] = 50)],
    ['the composer grows', () => (view.height = 250)],
    ['the composer shrinks', () => (view.height = 600)],
    ['the pane narrows and every line is taller', () => ((view.width = 400), (sizes = sizes.map((size) => size * 2)))],
    ['the pane widens and every line is shorter', () => ((view.width = 1600), (sizes = sizes.map((size) => size / 1.25)))],
  ])('when %s', (_, what) => {
    open();
    change(what);
    expect(fromEnd()).toBe(0);
    expect(scroll.atBottom()).toBe(true);
  });

  it('when the view is resized with no row changing', () => {
    open();
    view.height = 300;
    resized();
    expect(fromEnd()).toBe(0);
  });

  it('though many rows change one after another, and the page tells of each scroll late', () => {
    open();
    for (const size of [500, 900, 1300]) {
      change(() => (sizes[2] = size));
      change(() => (sizes[4] = size));
    }
    box.dispatchEvent(new Event('scroll'));
    expect(fromEnd()).toBe(0);
    change(() => (sizes[4] = 2000));
    expect(fromEnd()).toBe(0);
  });

  it('though the page is cut short and has grown again before anybody looks', () => {
    open();
    const was = sizes;
    sizes = [100, 300];
    top = end();
    sizes = [...was, 500];
    box.dispatchEvent(new Event('scroll'));
    change(() => {});
    expect(fromEnd()).toBe(0);
  });

  it('though the page was cut short and has its old size again before anybody looks', () => {
    open();
    change(() => (sizes[4] = 340));
    top -= 22;
    box.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(500);
    expect(fromEnd()).toBe(0);
  });

  it('but not when something else moves the view a long way: the browser’s search, a screen reader', () => {
    open();
    change(() => (sizes[4] = 340));
    personScrolls(200);
    vi.advanceTimersByTime(500);
    change(() => (sizes[4] = 600));
    expect(box.scrollTop).toBe(200);
  });

  it('though a key’s smooth scroll goes on to where the end was', () => {
    open();
    personScrolls(0);
    vi.advanceTimersByTime(1500);
    const goal = end();
    personScrolls(goal - 60);
    change(() => (sizes[4] = 330));
    expect(fromEnd()).toBe(0);
    vi.advanceTimersByTime(50);
    personScrolls(goal);
    vi.advanceTimersByTime(500);
    expect(fromEnd()).toBe(0);
    change(() => (sizes[4] = 600));
    expect(fromEnd()).toBe(0);
  });

  it('but not when the scrollbar is dragged up while the rows change', () => {
    open();
    box.dispatchEvent(new Event('pointerdown'));
    sizes[4] = 600;
    personScrolls(200);
    change(() => (sizes[4] = 700));
    window.dispatchEvent(new Event('pointerup'));
    vi.advanceTimersByTime(2000);
    change(() => (sizes[4] = 900));
    expect(box.scrollTop).toBe(200);
  });

  it('after a visit to another tab, whatever came meanwhile', () => {
    open();
    change(() => (view.height = 0));
    top = 0;
    sizes.push(700);
    change(() => (view.height = 400));
    expect(fromEnd()).toBe(0);
    change(() => (sizes[5] = 900));
    expect(fromEnd()).toBe(0);
  });

  it('having scrolled down to it, but not having left it by a little', () => {
    open();
    personScrolls(end() - 40);
    change(() => (sizes[4] = 600));
    expect(fromEnd()).toBe(340);
    personScrolls(end() - 20);
    change(() => (sizes[4] = 900));
    expect(fromEnd()).toBe(0);
  });
});

it('a reader who goes down to the end is at it, though the rows passed on the way have moved it', () => {
  sizes = [100, 300, 200, 100, 300, 800, 800];
  open();
  personScrolls(100);
  vi.advanceTimersByTime(1000);
  const goal = end();
  personScrolls(700);
  change(() => (sizes[5] = 1200));
  personScrolls(1400);
  expect(scroll.atBottom()).toBe(false);
  personScrolls(goal);
  change(() => (sizes[6] = 1000));
  expect(fromEnd()).toBe(0);
});

it('a reader who goes down to the end is at it, though the view was put right on the way and the key goes on to where the end was', () => {
  sizes = [100, 300, 200, 100, 300, 800, 800];
  open();
  personScrolls(100);
  vi.advanceTimersByTime(1000);
  const goal = end();
  personScrolls(700);
  change(() => (sizes[1] = 640));
  expect(box.scrollTop).toBe(1040);
  personScrolls(goal);
  // Nothing changes any more.
  vi.advanceTimersByTime(300);
  expect(fromEnd()).toBe(0);
});

describe('a reader who has scrolled back is left at the row they were reading', () => {
  /** Row 2 begins 100 pixels down the view. */
  const reading = () => {
    sizes = [100, 300, 200, 100, 300, 800];
    open();
    personScrolls(300);
    expect(rowAt(2)).toBe(100);
  };
  it.each<[string, () => void]>([
    ['the row running past the top grows', () => (sizes[1] = 900)],
    ['a row above the view shrinks', () => (sizes[0] = 20)],
    ['a row below grows', () => (sizes[4] = 900)],
    ['the composer grows', () => (view.height = 250)],
    ['the pane narrows', () => ((view.width = 400), (sizes = sizes.map((size) => size * 2)))],
  ])('when %s', (_, what) => {
    reading();
    change(what);
    expect(rowAt(2)).toBe(100);
    expect(scroll.atBottom()).toBe(false);
  });

  it('and after a visit to another tab', () => {
    reading();
    change(() => (view.height = 0));
    top = 0;
    sizes[0] = 400;
    change(() => (view.height = 400));
    expect(rowAt(2)).toBe(100);
  });

  it('and with the same words at the top when one row fills the view and its lines change width', () => {
    sizes = [100, 3000, 200];
    open();
    personScrolls(100 + 1500);
    change(() => ((view.width = 400), (sizes = [150, 4500, 300])));
    expect(box.scrollTop).toBe(150 + 2250);
  });

  it('though the row itself is replaced by the saved line, under another key', () => {
    sizes = [100, 300, 900];
    open();
    personScrolls(600);
    change(() => ((renamed = { 2: 'saved' }), (sizes[0] = 250)));
    expect(box.scrollTop).toBe(750);
  });

  it('while the browser moves the view because there is less to scroll, and there is more again', () => {
    sizes = [100, 300, 200];
    tail = 600;
    open();
    personScrolls(700);
    // The reply under the rows goes before its row comes.
    tail = 0;
    top = end();
    box.dispatchEvent(new Event('scroll'));
    change(() => sizes.push(600));
    expect(box.scrollTop).toBe(700);
  });
});

describe('a reply', () => {
  const says = (...lengths: number[]) => {
    for (const length of lengths) change(() => (tail = length));
  };
  const begins = () => {
    responding.set(true);
    TestBed.tick();
    vi.advanceTimersByTime(400);
  };
  const ends = (size: number) => {
    tail = 0;
    sizes.push(size);
    count.update((n) => n + 1);
    responding.set(false);
    TestBed.tick();
    change(() => {});
    vi.advanceTimersByTime(400);
    change(() => {});
  };
  const opened = () => {
    open();
    TestBed.tick();
  };

  it('is followed as it grows, and to its end, when the setting says so', () => {
    follow.set(true);
    opened();
    begins();
    says(50, 300, 900);
    expect(fromEnd()).toBe(0);
    ends(900);
    expect(fromEnd()).toBe(0);
  });

  it('does not take along a reader who has scrolled back, whatever the setting', () => {
    follow.set(true);
    opened();
    begins();
    personScrolls(100);
    says(50, 300, 900);
    ends(900);
    expect(box.scrollTop).toBe(100);
  });

  it('is shown as it begins and then grows under a view that stands still, without the setting', () => {
    opened();
    responding.set(true);
    TestBed.tick();
    says(60);
    expect(fromEnd()).toBe(0);
    vi.advanceTimersByTime(400);
    const at = box.scrollTop;
    says(300, 900);
    // What happens above does not move it either.
    change(() => (sizes[0] = 200));
    expect(box.scrollTop).toBe(at + 100);
    expect(scroll.atBottom()).toBe(false);
    ends(900);
    expect(box.scrollTop).toBe(at + 100);
    change(() => (sizes[5] = 1000));
    expect(box.scrollTop).toBe(at + 100);
  });

  it('is let grow under the view though its row comes a while before its words (#860)', () => {
    opened();
    begins();
    says(60);
    const at = box.scrollTop;
    says(2400);
    // The row takes the reply's place, with nothing in it yet.
    drawn = false;
    ends(100);
    vi.advanceTimersByTime(300);
    change(() => (sizes[5] = 2400));
    drawn = true;
    vi.advanceTimersByTime(300);
    change(() => {});
    expect(box.scrollTop).toBe(at);
    expect(scroll.atBottom()).toBe(false);
  });

  it('is waited for when its own row comes late, and the view is where it was', () => {
    opened();
    begins();
    says(60, 900);
    personScrolls(end() - 400);
    const at = box.scrollTop;
    responding.set(false);
    TestBed.tick();
    change(() => (tail = 0));
    expect(box.scrollTop).toBeLessThan(at);
    vi.advanceTimersByTime(500);
    sizes.push(150);
    count.update((n) => n + 1);
    TestBed.tick();
    change(() => {});
    change(() => (sizes[5] = 900));
    vi.advanceTimersByTime(500);
    change(() => (sizes[5] = 1000));
    expect(box.scrollTop).toBe(at);
  });

  it('leaves the line it answers in view when a note comes in above that line, as the line is saved', () => {
    opened();
    sizes.push(150);
    renamed = { 5: 'bubble' };
    newestOwn = 'bubble';
    count.update((n) => n + 1);
    responding.set(true);
    scroll.onUserMessage();
    TestBed.tick();
    says(40);
    vi.advanceTimersByTime(400);
    const at = rowAt(5);
    change(() => {
      sizes = [100, 300, 200, 100, 300, 280, 150];
      renamed = { 5: 'note', 6: 'saved' };
      newestOwn = 'saved';
    });
    expect(rowAt(6)).toBe(at);
    says(900);
    expect(rowAt(6)).toBe(at);
    // And when the line had its row already.
    change(() => {
      sizes.splice(5, 0, 280);
      renamed = { 5: 'another', 6: 'note', 7: 'saved' };
    });
    expect(rowAt(7)).toBe(at);
  });

  it('that fitted leaves the reader at the end, without the setting too', () => {
    opened();
    begins();
    says(60);
    ends(80);
    change(() => ((view.width = 400), (sizes = sizes.map((size) => size * 2))));
    expect(fromEnd()).toBe(0);
  });

  it('is under the line that was sent, which is always gone to', () => {
    opened();
    personScrolls(0);
    sizes.push(150);
    count.update((n) => n + 1);
    responding.set(true);
    scroll.onUserMessage();
    TestBed.tick();
    change(() => (tail = 40));
    expect(fromEnd()).toBe(0);
    vi.advanceTimersByTime(400);
    says(900);
    expect(fromEnd()).toBe(860);
  });
});

describe('a line that lands with nobody speaking', () => {
  const lands = () => {
    open();
    TestBed.tick();
    sizes.push(300);
    count.update((n) => n + 1);
    TestBed.tick();
    change(() => {});
    vi.advanceTimersByTime(400);
    change(() => (sizes[5] = 310));
  };
  it('is let stand under the view, without the setting', () => {
    lands();
    expect(fromEnd()).toBe(310);
  });
  it('is let stand though its words are drawn after its row', () => {
    drawn = false;
    open();
    TestBed.tick();
    const at = box.scrollTop;
    sizes.push(60);
    count.update((n) => n + 1);
    TestBed.tick();
    change(() => {});
    vi.advanceTimersByTime(400);
    change(() => (sizes[5] = 900));
    drawn = true;
    vi.advanceTimersByTime(400);
    change(() => {});
    expect(box.scrollTop).toBe(at);
  });
  it('is gone to with it', () => {
    follow.set(true);
    lands();
    expect(fromEnd()).toBe(0);
  });
  it('is gone to when it is a note of the staff’s, whatever the setting', () => {
    newestIsNote = true;
    lands();
    expect(fromEnd()).toBe(0);
  });
});

describe('the rest', () => {
  it('goes to the newest line at the press of the button, and stays', () => {
    open();
    personScrolls(0);
    expect(scroll.atBottom()).toBe(false);
    scroll.toBottom();
    change(() => (sizes[4] = 900));
    expect(fromEnd()).toBe(0);
    expect(scroll.atBottom()).toBe(true);
  });

  it('stays at a line it was sent to, by whoever', () => {
    open();
    // A search hit: the scroller is moved, and the rows change before the page tells of it.
    scroll.leaveFor();
    box.scrollTop = 100;
    change(() => (sizes[0] = 150));
    expect(rowAt(1)).toBe(0);
  });

  it('keeps a notice in its place when it opens as another row, just as a reply ends', () => {
    follow.set(true);
    open();
    const chip = document.createElement('button');
    chip.setAttribute('aria-expanded', 'false');
    box.append(chip);
    const at = rowAt(3);
    chip.getBoundingClientRect = () => ({ top: rowAt(3) }) as DOMRect;
    chip.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    chip.remove();
    scroll.onStreamComplete();
    change(() => {
      renamed = { 3: 'opened' };
      sizes[3] = 940;
      sizes.push(80);
    });
    vi.advanceTimersByTime(1000);
    change(() => {});
    expect(rowAt(3)).toBe(at);
    expect(scroll.atBottom()).toBe(false);
  });
  it('is still at the end for a reader who pressed something that opens nothing while a reply grew', () => {
    follow.set(true);
    responding.set(true);
    tail = 50;
    open();
    const copy = document.createElement('button');
    box.append(copy);
    const at = starts()[4]!;
    copy.getBoundingClientRect = () => ({ top: at - box.scrollTop }) as DOMRect;
    const was = box.scrollTop;
    copy.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    change(() => (tail = 400));
    expect(box.scrollTop).toBe(was);
    vi.advanceTimersByTime(1000);
    expect(fromEnd()).toBe(0);
  });
  it('keeps a button that opens something under the pointer, whatever it is called', () => {
    open();
    const source = document.createElement('button');
    box.append(source);
    source.getBoundingClientRect = () => ({ top: rowAt(4) }) as DOMRect;
    const at = rowAt(4);
    source.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    change(() => (sizes[4] = 900));
    vi.advanceTimersByTime(1000);
    change(() => {});
    expect(rowAt(4)).toBe(at);
  });
  const press = (index: number) => {
    const button = document.createElement('button');
    box.append(button);
    button.getBoundingClientRect = () => ({ top: rowAt(index) }) as DOMRect;
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return button;
  };
  it('keeps what was opened under the pointer when its words are drawn late', () => {
    open();
    const at = rowAt(4);
    press(4);
    vi.advanceTimersByTime(1500);
    change(() => (sizes[4] = 350));
    change(() => (sizes[4] = 1300));
    vi.advanceTimersByTime(1000);
    change(() => {});
    expect(rowAt(4)).toBe(at);
  });
  it('and when it gave way to another row first', () => {
    open();
    const at = rowAt(4);
    press(4).remove();
    change(() => (renamed = { 4: 'opened' }));
    vi.advanceTimersByTime(1500);
    change(() => (sizes[4] = 1300));
    vi.advanceTimersByTime(1000);
    expect(rowAt(4)).toBe(at);
  });
  it('and when the view was scrolled just before the press, which the page tells of after it', () => {
    open();
    vi.advanceTimersByTime(1000);
    top -= 18;
    // It runs past the top of the view: the row under it is the first that begins there.
    const at = rowAt(2);
    press(2);
    box.dispatchEvent(new Event('scroll'));
    change(() => (sizes[2] = 1100));
    vi.advanceTimersByTime(1000);
    change(() => {});
    expect(rowAt(2)).toBe(at);
  });
  it('and when a reply ended before any of it was drawn', () => {
    follow.set(true);
    open();
    press(3).remove();
    change(() => (renamed = { 3: 'opened' }));
    vi.advanceTimersByTime(700);
    change(() => sizes.push(80));
    scroll.onStreamComplete();
    expect(fromEnd()).toBe(0);
    const at = rowAt(3);
    change(() => (sizes[3] = 1300));
    vi.advanceTimersByTime(1000);
    change(() => {});
    expect(rowAt(3)).toBe(at);
    expect(scroll.atBottom()).toBe(false);
  });
  it('but is at the end when what was pressed opened something beside the chat', () => {
    open();
    press(4);
    change(() => ((view.width = 400), (sizes = sizes.map((size) => size * 2))));
    vi.advanceTimersByTime(1000);
    expect(fromEnd()).toBe(0);
  });
  it('and when something else grows later', () => {
    open();
    press(4);
    vi.advanceTimersByTime(1500);
    change(() => (sizes[1] = 900));
    expect(fromEnd()).toBe(0);
  });
  it('keeps what a reader unfolds under the pointer, at the end too', () => {
    const summary = document.createElement('summary');
    box.append(summary);
    document.body.append(box);
    // At the head of the last row, as a character's thinking is.
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect);
    vi.spyOn(summary, 'getBoundingClientRect').mockImplementation(() => ({ top: rowAt(4) }) as DOMRect);
    open();
    summary.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    change(() => (sizes[4] = 900));
    expect(rowAt(4)).toBe(100);
    vi.advanceTimersByTime(1000);
    change(() => (sizes[1] = 500));
    expect(rowAt(4)).toBe(100);
    box.remove();
  });
});
