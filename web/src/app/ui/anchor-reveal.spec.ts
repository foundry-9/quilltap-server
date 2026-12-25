import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { anchorReveal, revealAnchor } from './anchor-reveal';

/** A card that starts collapsed and opens itself when something navigates to it. */
@Component({
  selector: 'qt-test-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section [attr.id]="anchor()">
      @if (expanded()) {
        <p>Card body</p>
      }
    </section>
  `,
})
class Card {
  readonly anchor = input<string>();
  protected readonly expanded = signal(false);

  constructor() {
    anchorReveal(this.anchor, () => this.expanded.set(true));
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Card],
  template: `
    @if (shown()) {
      <qt-test-card data-testid="memories" [anchor]="anchor()" />
      <qt-test-card data-testid="album" anchor="photo-album" />
      <qt-test-card data-testid="unnamed" />
    }
  `,
})
class Page {
  readonly anchor = signal<string | undefined>('memories');
  readonly shown = signal(true);
}

describe('anchorReveal', () => {
  afterEach(() => clearBody());

  const body = (element: HTMLElement, testId: string) =>
    element.querySelector(`[data-testid="${testId}"] p`)?.textContent ?? null;

  it('opens the card whose anchor is revealed, and only that one', async () => {
    const { fixture, element } = mount(Page);
    await settle(fixture);
    expect(body(element, 'memories')).toBeNull();

    revealAnchor('memories');
    await settle(fixture);
    expect(body(element, 'memories')).toBe('Card body');
    expect(body(element, 'album')).toBeNull();
    expect(body(element, 'unnamed')).toBeNull();
  });

  it('does nothing for a card without an anchor', async () => {
    const { fixture, element } = mount(Page);
    await settle(fixture);
    window.dispatchEvent(new CustomEvent('qt:reveal-anchor', { detail: undefined }));
    window.dispatchEvent(new CustomEvent('qt:reveal-anchor', { detail: '' }));
    await settle(fixture);
    expect(body(element, 'unnamed')).toBeNull();
  });

  it('follows an anchor that changes', async () => {
    const { fixture, element } = mount(Page);
    fixture.componentInstance.anchor.set('conversations');
    await settle(fixture);

    revealAnchor('memories');
    await settle(fixture);
    expect(body(element, 'memories')).toBeNull();

    revealAnchor('conversations');
    await settle(fixture);
    expect(body(element, 'memories')).toBe('Card body');
  });

  it('takes a plain anchor and runs the handler on every reveal', () => {
    const onReveal = vi.fn();
    TestBed.runInInjectionContext(() => anchorReveal('photo-album', onReveal));
    revealAnchor('photo-album');
    revealAnchor('somewhere-else');
    revealAnchor('photo-album');
    expect(onReveal).toHaveBeenCalledTimes(2);
  });

  it('stops listening when its owner is destroyed', () => {
    const onReveal = vi.fn();
    TestBed.runInInjectionContext(() => anchorReveal('photo-album', onReveal));
    TestBed.resetTestingModule();
    revealAnchor('photo-album');
    expect(onReveal).not.toHaveBeenCalled();
  });
});
