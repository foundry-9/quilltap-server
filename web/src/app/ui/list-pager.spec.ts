import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { ListPager } from './list-pager';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ListPager],
  template: `<qt-list-pager [(page)]="page" [total]="total()" [pageSize]="pageSize()" [disabled]="disabled()" noun="conversations" />`,
})
class Host {
  readonly page = signal(0);
  readonly total = signal(120);
  readonly pageSize = signal(50);
  readonly disabled = signal(false);
}

async function render(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  const buttons = [...mounted.element.querySelectorAll('button')];
  return { ...mounted, host: mounted.fixture.componentInstance, previous: buttons[0], next: buttons[1] };
}

describe('ListPager', () => {
  afterEach(() => clearBody());

  it('is a named navigation with the range, the total and the page', async () => {
    const { element } = await render();
    const nav = element.querySelector('nav')!;
    expect(nav.getAttribute('aria-label')).toBe('Pages of conversations');
    expect(nav.className).toBe('flex flex-wrap items-center justify-between gap-2 py-2');
    const status = nav.querySelector('span')!;
    expect(status.textContent).toBe('1–50 of 120 · page 1 of 3');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.className).toBe('qt-text-small qt-text-secondary');
  });

  it('draws Previous and Next as small secondary buttons', async () => {
    const { previous, next } = await render();
    expect(previous.textContent).toBe('← Previous');
    expect(next.textContent).toBe('Next →');
    for (const button of [previous, next]) {
      expect(button.getAttribute('type')).toBe('button');
      expect(button.className).toBe('qt-button-secondary qt-button-sm');
    }
  });

  it('renders nothing for a single page', async () => {
    const { element } = await render((host) => host.total.set(50));
    expect(element.querySelector('nav')).toBeNull();
    expect(element.querySelector('qt-list-pager')!.childElementCount).toBe(0);
  });

  it('renders nothing for an empty list', async () => {
    const { element } = await render((host) => host.total.set(0));
    expect(element.querySelector('nav')).toBeNull();
  });

  it('cannot go before the first page or past the last', async () => {
    const first = await render();
    expect(first.previous.disabled).toBe(true);
    expect(first.next.disabled).toBe(false);
    clearBody();

    const last = await render((host) => host.page.set(2));
    expect(last.previous.disabled).toBe(false);
    expect(last.next.disabled).toBe(true);
  });

  it('moves a page at a time and reports it', async () => {
    const { fixture, host, element, next } = await render();
    next.click();
    expect(host.page()).toBe(1);
    await settle(fixture);
    expect(byText('51–100 of 120 · page 2 of 3', element)).toBeTruthy();

    element.querySelectorAll('button')[0].click();
    expect(host.page()).toBe(0);
  });

  it('ends the last page at the total', async () => {
    const { element } = await render((host) => host.page.set(2));
    expect(element.querySelector('span')!.textContent).toBe('101–120 of 120 · page 3 of 3');
  });

  it('disables both buttons while a fetch is in flight', async () => {
    const { host, previous, next } = await render((h) => {
      h.page.set(1);
      h.disabled.set(true);
    });
    expect(previous.disabled).toBe(true);
    expect(next.disabled).toBe(true);
    next.click();
    expect(host.page()).toBe(1);
  });
});
