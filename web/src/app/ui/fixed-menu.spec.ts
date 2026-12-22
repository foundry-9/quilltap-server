import { ChangeDetectionStrategy, Component, ElementRef, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { fixedMenu, fixedMenuPlacement, type FixedMenuOptions } from './fixed-menu';

function anchorAt(top: number, bottom: number, right = 900): HTMLButtonElement {
  const button = document.createElement('button');
  button.getBoundingClientRect = () =>
    ({ top, bottom, right, left: right - 24, width: 24, height: bottom - top, x: right - 24, y: top }) as DOMRect;
  return button;
}

/** A row with a ⋮ button and its menu, the way a list row would use the helper. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div #container data-testid="container">
      <button
        #button
        type="button"
        aria-label="More actions"
        aria-haspopup="menu"
        [attr.aria-expanded]="menu.open()"
        (click)="menu.setOpen(!menu.open())"
      ></button>
      @if (menu.open()) {
        <div role="menu" [style]="menu.style()">
          <button type="button" role="menuitem">Rename</button>
        </div>
      }
    </div>
  `,
})
class Row {
  private readonly container = viewChild<ElementRef<HTMLElement>>('container');
  private readonly button = viewChild<ElementRef<HTMLElement>>('button');
  readonly menu = fixedMenu({ container: this.container, anchor: this.button });
}

beforeEach(() => {
  vi.stubGlobal('innerHeight', 800);
  vi.stubGlobal('innerWidth', 1000);
});

afterEach(() => {
  clearBody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The arithmetic is `lib/ui/fixed-menu.ts`, shared with React; these cases
// hold that the function this file hands on is that one.
describe('fixedMenuPlacement', () => {
  it('opens downward, right-aligned, when there is room below', () => {
    expect(fixedMenuPlacement(anchorAt(100, 124))).toEqual({
      position: 'fixed',
      right: 100,
      top: 128,
      maxHeight: 800 - 124 - 4,
      overflowY: 'auto',
    });
  });

  it('opens upward when the room below is short and above is longer', () => {
    const style = fixedMenuPlacement(anchorAt(700, 724));
    expect(style.bottom).toBe(800 - 700 + 4);
    expect(style.top).toBeUndefined();
    expect(style.maxHeight).toBe(696);
  });

  it('stays downward when short below but shorter still above', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124), 2000);
    expect(style.top).toBe(128);
    expect(style.bottom).toBeUndefined();
  });

  it('keeps a minimum height and a gap from the right edge', () => {
    const style = fixedMenuPlacement(anchorAt(770, 790, 1000));
    expect(style.right).toBe(4);
    expect(style.maxHeight).toBeGreaterThanOrEqual(120);
  });
});

describe('fixedMenuPlacement aligned to the start (#464)', () => {
  it('left-aligns the menu to its button instead of right-aligning it', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124, 300), undefined, 'start');
    expect(style.left).toBe(276);
    expect(style.right).toBeUndefined();
    expect(style.top).toBe(128);
  });

  it('keeps a gap from the left edge', () => {
    const style = fixedMenuPlacement(anchorAt(100, 124, 10), undefined, 'start');
    expect(style.left).toBe(4);
  });
});

describe('fixedMenuPlacement inside an ancestor that captures position: fixed', () => {
  it('places the menu against a backdrop-filtered ancestor, not the viewport', () => {
    const header = document.createElement('div');
    header.getBoundingClientRect = () =>
      ({ top: 50, left: 200, right: 950, bottom: 250, width: 750, height: 200, x: 200, y: 50 }) as DOMRect;
    Object.defineProperty(header, 'clientWidth', { configurable: true, value: 750 });
    Object.defineProperty(header, 'clientHeight', { configurable: true, value: 200 });
    const button = anchorAt(100, 124, 900);
    header.appendChild(button);
    document.body.appendChild(header);

    // jsdom does not know backdrop-filter; report it the way a browser would.
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      const style = real(el);
      if (el === header) return { ...style, backdropFilter: 'blur(8px)' } as CSSStyleDeclaration;
      return style;
    });
    const style = fixedMenuPlacement(button);
    // The button's right edge sits 50px inside the header's; its bottom 74px below the header's top.
    expect(style.right).toBe(50);
    expect(style.top).toBe(124 + 4 - 50);
  });
});

describe('fixedMenu', () => {
  let container: HTMLDivElement;
  let inside: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    inside = document.createElement('div');
    container.appendChild(inside);
    document.body.appendChild(container);
  });

  function make(options: Partial<FixedMenuOptions> = {}) {
    const menu = TestBed.runInInjectionContext(() =>
      fixedMenu({ container: () => container, anchor: () => anchorAt(100, 124), ...options }),
    );
    TestBed.tick();
    return menu;
  }

  function openMenu(options: Partial<FixedMenuOptions> = {}) {
    const menu = make(options);
    menu.setOpen(true);
    // The scroll and resize listeners go on with the next render.
    TestBed.tick();
    return menu;
  }

  it('starts closed and opens with a placement style', () => {
    const menu = make();
    expect(menu.open()).toBe(false);
    expect(menu.menuStyle()).toBeNull();
    expect(menu.style()).toBeNull();

    menu.setOpen(true);
    expect(menu.open()).toBe(true);
    expect(menu.menuStyle()).toMatchObject({ position: 'fixed', top: 128 });
  });

  it('stays closed when opened without an anchor', () => {
    const menu = make({ anchor: () => undefined });
    menu.setOpen(true);
    expect(menu.open()).toBe(false);
  });

  it('ignores a scroll inside its container', () => {
    const menu = openMenu();
    inside.dispatchEvent(new Event('scroll'));
    expect(menu.open()).toBe(true);
  });

  it('closes on a scroll outside its container', () => {
    const menu = openMenu();
    document.dispatchEvent(new Event('scroll'));
    expect(menu.open()).toBe(false);
  });

  it('closes on resize', () => {
    const menu = openMenu();
    window.dispatchEvent(new Event('resize'));
    expect(menu.open()).toBe(false);
  });

  it('closes on setOpen(false) and on close()', () => {
    const menu = openMenu();
    menu.setOpen(false);
    expect(menu.open()).toBe(false);
    menu.setOpen(true);
    menu.close();
    expect(menu.open()).toBe(false);
    expect(menu.menuStyle()).toBeNull();
  });

  it('listens only while open', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    const menu = make();
    expect(add.mock.calls.filter(([type]) => type === 'scroll' || type === 'resize')).toHaveLength(0);

    menu.setOpen(true);
    TestBed.tick();
    expect(add.mock.calls.filter(([type]) => type === 'scroll' || type === 'resize')).toHaveLength(2);

    menu.close();
    TestBed.tick();
    expect(remove.mock.calls.filter(([type]) => type === 'scroll' || type === 'resize')).toHaveLength(2);
  });

  it('takes the room and the alignment the caller names', () => {
    const tall = openMenu({ room: 2000 });
    expect(tall.menuStyle()).toMatchObject({ top: 128 });
    expect(tall.menuStyle()?.bottom).toBeUndefined();

    const start = openMenu({ anchor: () => anchorAt(100, 124, 300), align: 'start' });
    expect(start.menuStyle()).toMatchObject({ left: 276 });
    expect(start.menuStyle()?.right).toBeUndefined();
  });

  it('writes the placement in pixels for a style binding', () => {
    const down = openMenu();
    expect(down.style()).toEqual({
      position: 'fixed',
      right: '100px',
      top: '128px',
      'max-height': '672px',
      'overflow-y': 'auto',
    });

    const up = openMenu({ anchor: () => anchorAt(700, 724, 300), align: 'start' });
    expect(up.style()).toEqual({
      position: 'fixed',
      left: '276px',
      bottom: '104px',
      'max-height': '696px',
      'overflow-y': 'auto',
    });
  });

  describe('on a row', () => {
    it('places the menu beside its button and closes it on an outside scroll', async () => {
      const { fixture, element } = mount(Row);
      await settle(fixture);
      const button = element.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!;
      button.getBoundingClientRect = anchorAt(100, 124).getBoundingClientRect;
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(element.querySelector('[role="menu"]')).toBeNull();

      button.click();
      await settle(fixture);
      const menu = element.querySelector<HTMLElement>('[role="menu"]')!;
      expect(button.getAttribute('aria-expanded')).toBe('true');
      expect(menu.style.position).toBe('fixed');
      expect(menu.style.right).toBe('100px');
      expect(menu.style.top).toBe('128px');
      expect(menu.style.maxHeight).toBe('672px');
      expect(menu.style.overflowY).toBe('auto');

      // The menu's own overflow scrolling does not close it.
      menu.dispatchEvent(new Event('scroll'));
      await settle(fixture);
      expect(element.querySelector('[role="menu"]')).not.toBeNull();

      document.dispatchEvent(new Event('scroll'));
      await settle(fixture);
      expect(element.querySelector('[role="menu"]')).toBeNull();
      expect(button.getAttribute('aria-expanded')).toBe('false');
    });

    it('stops listening when the row is destroyed while its menu is open', async () => {
      const { fixture, element } = mount(Row);
      await settle(fixture);
      element.querySelector<HTMLButtonElement>('button[aria-label="More actions"]')!.click();
      await settle(fixture);
      const remove = vi.spyOn(window, 'removeEventListener');
      fixture.destroy();
      expect(remove.mock.calls.filter(([type]) => type === 'scroll' || type === 'resize')).toHaveLength(2);
    });
  });
});
