import { ChangeDetectionStrategy, Component, ElementRef, signal, viewChild } from '@angular/core';

import { FLOATING_LAYER_ATTR } from '@/lib/ui/floating-layer';

import { clearBody, mount, pressKey, pressMouse, settle } from '../testing/dom';
import { clickOutside } from './click-outside';

/** A menu with a toggle, as a surface would wire the helper. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-testid="outside">
      <div #menu data-testid="menu"><button type="button" data-testid="inside">Inside</button></div>
      <button #toggle type="button" data-testid="toggle">Toggle</button>
      <button #second type="button" data-testid="second">Second</button>
    </div>
  `,
})
class Host {
  static escapeCapture = false;
  static bare = false;
  static noElement = false;

  readonly enabled = signal(true);
  readonly excluding = signal(false);
  readonly withEscape = signal(true);
  readonly outside = vi.fn();
  readonly escape = vi.fn();

  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  private readonly toggle = viewChild<ElementRef<HTMLElement>>('toggle');
  private readonly second = viewChild<ElementRef<HTMLElement>>('second');

  constructor() {
    const element = () => (Host.noElement ? null : this.menu()?.nativeElement);
    if (Host.bare) {
      clickOutside({ element, onClickOutside: this.outside });
      return;
    }
    clickOutside({
      element,
      onClickOutside: this.outside,
      enabled: () => this.enabled(),
      exclude: () => (this.excluding() ? [this.toggle()?.nativeElement, this.second()?.nativeElement, null] : []),
      onEscape: () => (this.withEscape() ? this.escape : undefined),
      escapeCapture: Host.escapeCapture,
    });
  }
}

const at = (testId: string) => document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;

describe('clickOutside', () => {
  beforeEach(() => {
    Host.escapeCapture = false;
    Host.bare = false;
    Host.noElement = false;
  });
  afterEach(() => clearBody());

  describe('click outside detection', () => {
    it('calls the callback, with the event, when a press lands outside', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const event = pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.outside).toHaveBeenCalledWith(event);
    });

    it('does not call the callback when a press lands inside', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      pressMouse(at('inside'));
      pressMouse(at('menu'));
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('handles a missing element gracefully: every press is outside', async () => {
      Host.noElement = true;
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(() => pressMouse(at('inside'))).not.toThrow();
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });

    it('is active by default, with no options beyond the element and the callback', async () => {
      Host.bare = true;
      const { fixture } = mount(Host);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });
  });

  describe('enabled', () => {
    it('does not detect presses when disabled', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.enabled.set(false);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('detects presses when enabled', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.enabled.set(true);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });

    it('toggles detection as enabled changes', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.enabled.set(false);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();

      fixture.componentInstance.enabled.set(true);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);

      fixture.componentInstance.enabled.set(false);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });
  });

  describe('exclude', () => {
    it('does not call the callback for a press on an excluded element', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.excluding.set(true);
      await settle(fixture);
      pressMouse(at('toggle'));
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('calls the callback for a press outside the excluded elements', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.excluding.set(true);
      await settle(fixture);
      pressMouse(document.body);
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });

    it('handles several excluded elements', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.excluding.set(true);
      await settle(fixture);
      pressMouse(at('toggle'));
      pressMouse(at('second'));
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('a press on the toggle is outside when nothing is excluded', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      pressMouse(at('toggle'));
      expect(fixture.componentInstance.outside).toHaveBeenCalledTimes(1);
    });
  });

  describe('escape key handling', () => {
    it('calls onEscape, with the event, when Escape is pressed', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const event = new KeyboardEvent('keydown', { key: 'Escape' });
      document.dispatchEvent(event);
      expect(fixture.componentInstance.escape).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.escape).toHaveBeenCalledWith(event);
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('adds no key listener when onEscape is not given', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.withEscape.set(false);
      await settle(fixture);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(fixture.componentInstance.escape).not.toHaveBeenCalled();
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('does not call onEscape for other keys', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      expect(fixture.componentInstance.escape).not.toHaveBeenCalled();
    });

    it('does not call onEscape when disabled', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.enabled.set(false);
      await settle(fixture);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(fixture.componentInstance.escape).not.toHaveBeenCalled();
    });
  });

  describe('escapeCapture', () => {
    it('handles Escape in the capture phase and keeps it from reaching outer listeners', async () => {
      Host.escapeCapture = true;
      const outer = vi.fn();
      document.addEventListener('keydown', outer);
      const { fixture } = mount(Host);
      await settle(fixture);

      const event = pressKey('Escape', at('inside'));

      expect(fixture.componentInstance.escape).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      expect(outer).not.toHaveBeenCalled();
      document.removeEventListener('keydown', outer);
    });

    it('lets Escape propagate without it', async () => {
      const outer = vi.fn();
      document.addEventListener('keydown', outer);
      const { fixture } = mount(Host);
      await settle(fixture);

      const event = pressKey('Escape', at('inside'));

      expect(fixture.componentInstance.escape).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(false);
      expect(outer).toHaveBeenCalledTimes(1);
      document.removeEventListener('keydown', outer);
    });
  });

  describe('cleanup', () => {
    it('removes its listeners when its injector goes', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      const { outside, escape } = fixture.componentInstance;
      fixture.destroy();

      pressMouse(document.body);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

      expect(outside).not.toHaveBeenCalled();
      expect(escape).not.toHaveBeenCalled();
    });
  });

  describe('topmost floating layer', () => {
    let inner: HTMLButtonElement;

    function addLayer(): void {
      const layer = document.createElement('div');
      layer.setAttribute(FLOATING_LAYER_ATTR, '');
      inner = document.createElement('button');
      layer.appendChild(inner);
      document.body.appendChild(layer);
    }

    it('does not treat a press inside the floating layer as outside', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      addLayer();
      pressMouse(inner);
      expect(fixture.componentInstance.outside).not.toHaveBeenCalled();
    });

    it('ignores Escape pressed inside the floating layer, even in capture mode', async () => {
      Host.escapeCapture = true;
      const { fixture } = mount(Host);
      await settle(fixture);
      addLayer();
      const event = pressKey('Escape', inner);
      expect(fixture.componentInstance.escape).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('still handles Escape pressed elsewhere', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      addLayer();
      pressKey('Escape', document.body);
      expect(fixture.componentInstance.escape).toHaveBeenCalledTimes(1);
    });
  });
});
