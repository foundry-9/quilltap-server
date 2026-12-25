import { ChangeDetectionStrategy, Component, ElementRef, signal, viewChild } from '@angular/core';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { clearBody, mount, settle } from '../testing/dom';
import { keepNewestInView } from './keep-newest-in-view';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<div #list>@for (line of lines(); track line) {<p>{{ line }}</p>}<div #end></div></div>`,
})
class Host {
  readonly lines = signal(['One.']);
  readonly active = signal(true);
  readonly list = viewChild.required<ElementRef<HTMLElement>>('list');
  private readonly end = viewChild.required<ElementRef<HTMLElement>>('end');

  constructor() {
    keepNewestInView({
      list: this.list,
      end: this.end,
      watch: () => {
        this.lines();
        return this.active();
      },
    });
  }
}

const scrolled = vi.fn();
beforeEach(() => {
  Element.prototype.scrollIntoView = scrolled;
});
afterEach(() => {
  clearBody();
  scrolled.mockClear();
});

it('follows words drawn after their row, until the reader takes hold, and again at the next line', async () => {
  const { fixture } = mount(Host);
  await settle(fixture);
  const { lines, list } = fixture.componentInstance;
  const drawLater = async () => {
    scrolled.mockClear();
    list().nativeElement.querySelector('p')!.append(document.createElement('b'));
    await new Promise((resolve) => setTimeout(resolve));
  };
  await drawLater();
  expect(scrolled).toHaveBeenCalled();

  list().nativeElement.dispatchEvent(new Event('wheel'));
  await drawLater();
  expect(scrolled).not.toHaveBeenCalled();

  lines.set(['One.', 'Two.']);
  await settle(fixture);
  expect(scrolled).toHaveBeenCalled();
  await drawLater();
  expect(scrolled).toHaveBeenCalled();
});

it('leaves a transcript that is off screen alone', async () => {
  const { fixture } = mount(Host);
  fixture.componentInstance.active.set(false);
  await settle(fixture);
  scrolled.mockClear();
  fixture.componentInstance.lines.set(['Two.']);
  await settle(fixture);
  expect(scrolled).not.toHaveBeenCalled();
});
