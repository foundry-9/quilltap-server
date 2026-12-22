import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { Icon, type IconName } from './icon';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  template: `
    <qt-icon data-testid="plain" [name]="name()" />
    <qt-icon data-testid="sized" name="settings" class="w-5 h-5 qt-text-secondary" />
    <qt-icon data-testid="labelled" name="close" class="w-4 h-4" [title]="title()" />
    <qt-icon data-testid="static-title" name="close" title="Close" />
    <qt-icon data-testid="styled" name="brand" [style.width.px]="18" />
  `,
})
class Host {
  readonly name = signal<IconName>('settings');
  readonly title = signal<string | undefined>('Close');
}

describe('Icon', () => {
  afterEach(() => clearBody());

  function icon(element: HTMLElement, testId: string): HTMLElement {
    const el = element.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    if (!el) throw new Error(`no icon ${testId}`);
    return el;
  }

  it('is a qt-icon carrying its name, and nothing inside', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    const el = icon(element, 'plain');
    expect(el.className).toBe('qt-icon');
    expect(el.getAttribute('data-icon')).toBe('settings');
    expect(el.childNodes).toHaveLength(0);
  });

  it('follows its name', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.name.set('close');
    await settle(fixture);
    expect(icon(element, 'plain').getAttribute('data-icon')).toBe('close');
  });

  it('is decorative without a title', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    const el = icon(element, 'plain');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.hasAttribute('role')).toBe(false);
    expect(el.hasAttribute('aria-label')).toBe(false);
    expect(el.hasAttribute('title')).toBe(false);
  });

  it('keeps the caller\'s size and colour classes beside qt-icon', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    const el = icon(element, 'sized');
    for (const name of ['qt-icon', 'w-5', 'h-5', 'qt-text-secondary']) {
      expect(el.classList.contains(name)).toBe(true);
    }
  });

  it('is an image named by its title when it has one', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    for (const testId of ['labelled', 'static-title']) {
      const el = icon(element, testId);
      expect(el.getAttribute('role')).toBe('img');
      expect(el.getAttribute('aria-label')).toBe('Close');
      expect(el.getAttribute('title')).toBe('Close');
      expect(el.hasAttribute('aria-hidden')).toBe(false);
    }
  });

  it('turns decorative again when its title goes', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    fixture.componentInstance.title.set(undefined);
    await settle(fixture);
    const el = icon(element, 'labelled');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.hasAttribute('role')).toBe(false);
    expect(el.hasAttribute('aria-label')).toBe(false);
    expect(el.hasAttribute('title')).toBe(false);
  });

  it('treats an empty title as none', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.title.set('');
    await settle(fixture);
    const el = icon(element, 'labelled');
    expect(el.getAttribute('aria-hidden')).toBe('true');
    expect(el.hasAttribute('role')).toBe(false);
  });

  it('takes an inline style from the caller', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    expect(icon(element, 'styled').style.width).toBe('18px');
  });
});
