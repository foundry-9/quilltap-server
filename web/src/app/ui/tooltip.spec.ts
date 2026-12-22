import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount } from '../testing/dom';
import { Tooltip, TooltipContent } from './tooltip';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Tooltip],
  template: `
    @if (mounted()) {
      <qt-tooltip content="Copy message" [pinnable]="pinnable()" [placement]="placement()" class="shrink-0" bubbleClass="max-w-xs">
        <button type="button">copy</button>
      </qt-tooltip>
    }
    <div data-testid="elsewhere"></div>
  `,
})
class Host {
  readonly mounted = signal(true);
  readonly pinnable = signal(false);
  readonly placement = signal<'top' | 'bottom'>('top');
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Tooltip, TooltipContent],
  template: `
    <qt-tooltip pinnable>
      <button type="button">badge</button>
      <ng-template qtTooltipContent><p class="qt-tooltip-heading">What looked off</p></ng-template>
    </qt-tooltip>
    <qt-tooltip data-testid="empty"><button type="button">bare</button></qt-tooltip>
  `,
})
class Structured {}

const bubble = () => document.querySelector<HTMLElement>('[role="tooltip"]');
const anchor = () => document.querySelector<HTMLElement>('qt-tooltip') as HTMLElement;
const trigger = () => anchor().querySelector('button') as HTMLButtonElement;
const elsewhere = () => document.querySelector('[data-testid="elsewhere"]') as HTMLElement;

/** jsdom has no layout and a patchy PointerEvent, so pointer events are stood in for by mouse events. */
function pointer(type: string, target: EventTarget, pointerType?: string): void {
  const event = new MouseEvent(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave', cancelable: true });
  if (pointerType) Object.defineProperty(event, 'pointerType', { value: pointerType });
  target.dispatchEvent(event);
}

describe('qt-tooltip', () => {
  let fixture: ComponentFixture<Host>;

  /** Timers are faked, so rendering is driven by hand. */
  const render = (target: ComponentFixture<unknown> = fixture) => {
    target.detectChanges();
    target.detectChanges();
  };
  const advance = (ms: number) => {
    vi.advanceTimersByTime(ms);
    render();
  };
  const hover = () => {
    pointer('pointerenter', anchor());
    advance(250);
  };
  const stubFocusVisible = (visible: boolean) => {
    const real = Element.prototype.matches;
    return vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':focus-visible' ? visible : real.call(this, selector);
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    fixture = mount(Host).fixture;
    render();
  });
  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    clearBody();
  });

  it('draws the anchor round the trigger, with the caller’s classes', () => {
    expect(anchor().classList.contains('qt-tooltip-anchor')).toBe(true);
    expect(anchor().classList.contains('shrink-0')).toBe(true);
    expect(anchor().contains(trigger())).toBe(true);
  });

  it('stays hidden until the pointer has dwelt on the trigger', () => {
    expect(bubble()).toBeNull();

    pointer('pointerenter', anchor());
    render();
    expect(bubble()).toBeNull();

    advance(250);
    expect(bubble()?.textContent).toBe('Copy message');
  });

  it('draws the bubble on the window, hidden from assistive tech, with its hooks', () => {
    hover();
    const tip = bubble() as HTMLElement;
    expect(tip.parentElement?.tagName).toBe('BODY');
    expect(tip.className).toBe('qt-tooltip max-w-xs');
    expect(tip.getAttribute('aria-hidden')).toBe('true');
    expect(tip.getAttribute('data-placement')).toBe('bottom');
    expect(tip.hasAttribute('data-pinned')).toBe(false);
    expect(tip.hasAttribute('data-interactive')).toBe(false);
    expect(tip.style.visibility).toBe('visible');
  });

  it('closes when the pointer leaves', () => {
    hover();
    pointer('pointerleave', anchor());
    advance(200);
    expect(bubble()).toBeNull();
  });

  it('keeps a pinned bubble open after the pointer leaves, until Escape', () => {
    fixture.componentInstance.pinnable.set(true);
    render();

    trigger().click();
    render();
    expect(bubble()).not.toBeNull();
    expect(bubble()?.getAttribute('data-pinned')).toBe('true');
    expect(bubble()?.getAttribute('data-interactive')).toBe('true');

    pointer('pointerleave', anchor());
    advance(500);
    expect(bubble()).not.toBeNull();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    render();
    expect(bubble()).toBeNull();
  });

  it('unpins on a second click', () => {
    fixture.componentInstance.pinnable.set(true);
    render();
    trigger().click();
    render();
    trigger().click();
    render();
    expect(bubble()).toBeNull();
  });

  it('follows its anchor when the page scrolls under it', () => {
    // jsdom measures nothing, so both rects are stood in for: the anchor moves,
    // the bubble keeps a constant size.
    let anchorTop = 500;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isBubble = this.classList.contains('qt-tooltip');
      const top = isBubble ? 0 : anchorTop;
      const height = isBubble ? 40 : 20;
      return { top, bottom: top + height, left: 100, right: 128, width: 28, height, x: 100, y: top, toJSON: () => ({}) } as DOMRect;
    });

    hover();
    // 500 (anchor top) − 40 (bubble height) − 6 (gap)
    expect(bubble()?.style.top).toBe('454px');
    expect(bubble()?.style.left).toBe('100px');
    expect(bubble()?.getAttribute('data-placement')).toBe('top');

    anchorTop = 300;
    window.dispatchEvent(new Event('scroll'));
    advance(50);
    expect(bubble()?.style.top).toBe('254px');
  });

  it('flips below the trigger when there is no room above', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isBubble = this.classList.contains('qt-tooltip');
      const top = isBubble ? 0 : 10;
      const height = isBubble ? 40 : 20;
      return { top, bottom: top + height, left: 0, right: 28, width: 28, height, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    hover();
    expect(bubble()?.getAttribute('data-placement')).toBe('bottom');
    // 30 (anchor bottom) + 6 (gap); held 8px clear of the left edge.
    expect(bubble()?.style.top).toBe('36px');
    expect(bubble()?.style.left).toBe('8px');
  });

  it('closes when the pointer turns up elsewhere without a pointerleave', () => {
    // The trigger re-rendering under the pointer, or an overlay landing on it,
    // swallows the leave event; the next movement anywhere must still close it.
    hover();
    expect(bubble()).not.toBeNull();

    pointer('pointermove', elsewhere());
    advance(200);
    expect(bubble()).toBeNull();
  });

  it('stays open while the pointer moves over its own trigger', () => {
    hover();
    pointer('pointermove', trigger());
    advance(500);
    expect(bubble()).not.toBeNull();
  });

  it('closes on a press elsewhere, pinned or not', () => {
    hover();
    pointer('pointerdown', elsewhere());
    render();
    expect(bubble()).toBeNull();
  });

  it('closes when the window loses focus', () => {
    hover();
    window.dispatchEvent(new Event('blur'));
    render();
    expect(bubble()).toBeNull();
  });

  it('ignores focus that did not come from the keyboard', () => {
    // A click, or a dialog returning focus to its trigger on close: no request
    // for a tooltip, and nothing would ever close one opened that way.
    stubFocusVisible(false);
    trigger().focus();
    render();
    expect(bubble()).toBeNull();
  });

  it('opens on keyboard focus and survives the pointer wandering off', () => {
    stubFocusVisible(true);
    trigger().focus();
    render();
    expect(bubble()).not.toBeNull();

    pointer('pointermove', elsewhere());
    advance(200);
    expect(bubble()).not.toBeNull();

    trigger().blur();
    render();
    expect(bubble()).toBeNull();
  });

  it('does not open from a touch', () => {
    pointer('pointerenter', anchor(), 'touch');
    advance(250);
    expect(bubble()).toBeNull();
  });

  it('does not respond to clicks when it is not pinnable', () => {
    trigger().click();
    render();
    expect(bubble()).toBeNull();
  });

  it('takes its bubble with it when it is destroyed while open', () => {
    hover();
    expect(bubble()).not.toBeNull();
    fixture.componentInstance.mounted.set(false);
    render();
    expect(bubble()).toBeNull();
  });

  it('draws structured contents from a template, and nothing with no contents', () => {
    clearBody();
    const structured = mount(Structured).fixture;
    render(structured);
    const [badge, bare] = [...document.querySelectorAll<HTMLButtonElement>('qt-tooltip button')];
    expect(document.querySelector('.qt-tooltip-heading')).toBeNull();

    badge?.click();
    render(structured);
    expect(bubble()?.querySelector('.qt-tooltip-heading')?.textContent).toBe('What looked off');

    pointer('pointerenter', bare?.parentElement as HTMLElement);
    vi.advanceTimersByTime(250);
    render(structured);
    expect(document.querySelectorAll('[role="tooltip"]')).toHaveLength(1);
  });
});
