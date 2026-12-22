import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, pressKey } from '../testing/dom';
import { ActivateOnKey } from './activate-on-key';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ActivateOnKey],
  template: `
    <div data-testid="card" role="button" tabindex="0" qtActivateOnKey (click)="cardClicks.set(cardClicks() + 1)">
      <span data-testid="name" role="button" tabindex="0" qtActivateOnKey>Ottoline Vance</span>
      <button type="button" data-testid="inner" (click)="$event.stopPropagation(); innerClicks.set(innerClicks() + 1)">Rename</button>
    </div>
  `,
})
class Host {
  readonly cardClicks = signal(0);
  readonly innerClicks = signal(0);
}

function setup() {
  const { fixture, element } = mount(Host);
  const find = (id: string) => element.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  return { host: fixture.componentInstance, card: find('card'), name: find('name'), inner: find('inner') };
}

describe('ActivateOnKey', () => {
  afterEach(() => clearBody());

  it('clicks the element on Enter and on Space, and stops the key doing anything else', () => {
    const { host, card } = setup();
    const enter = pressKey('Enter', card);
    expect(host.cardClicks()).toBe(1);
    expect(enter.defaultPrevented).toBe(true);

    const space = pressKey(' ', card);
    expect(host.cardClicks()).toBe(2);
    expect(space.defaultPrevented).toBe(true);
  });

  it('ignores other keys', () => {
    const { host, card } = setup();
    for (const key of ['a', 'Tab', 'Escape', 'ArrowDown']) {
      expect(pressKey(key, card).defaultPrevented).toBe(false);
    }
    expect(host.cardClicks()).toBe(0);
  });

  it('leaves a key pressed on something inside the element alone', () => {
    const { host, card, inner } = setup();
    const event = pressKey('Enter', inner);
    expect(event.defaultPrevented).toBe(false);
    expect(host.cardClicks()).toBe(0);
    expect(host.innerClicks()).toBe(0);
    expect(card).toBeTruthy();
  });

  it('sends a real click, so a handler further up answers it once', () => {
    const { host, name } = setup();
    // The name has no click handler of its own; its click bubbles to the card.
    // The card's own directive sees the key too, but not as its own target.
    pressKey('Enter', name);
    expect(host.cardClicks()).toBe(1);
  });
});
