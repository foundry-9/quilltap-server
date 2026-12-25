import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { clearBody, mount } from '../../testing/dom';
import { DISGUISE_OVERLAY, injectDisguiseOverlay } from './disguise-overlay';
import { DisguisePlaceholderAvatar, DisguisePortrait } from './disguise-preview';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisePlaceholderAvatar, DisguisePortrait],
  template: `
    <qt-disguise-portrait url="/face.webp" [size]="28" name="Count Orlov" />
    <qt-disguise-placeholder-avatar name="Miss Fenwick" testId="streaming-mask" />
  `,
})
class Host {
  readonly overlay = injectDisguiseOverlay();
  readonly same = inject(DISGUISE_OVERLAY);
}

afterEach(clearBody);

describe('a disguise’s portrait', () => {
  it('is its picture at the size asked, or the mask with the name beneath', () => {
    const { element } = mount(Host);
    const picture = element.querySelector('img')!;
    expect(picture.alt).toBe('Portrait of Count Orlov');
    expect([picture.style.width, picture.style.height]).toEqual(['28px', '28px']);
    const mask = element.querySelector<HTMLElement>('[data-testid="streaming-mask"]')!;
    expect(mask.getAttribute('aria-label')).toBe('Miss Fenwick: no portrait yet');
    expect([mask.style.width, mask.style.height]).toEqual(['120px', '150px']);
    expect(mask.querySelector('[data-icon="mask"]')).toBeTruthy();
    expect(element.querySelector('.qt-label')!.textContent).toBe('Miss Fenwick');
  });
});

describe('the disguise overlay', () => {
  it('disguises nobody outside the Salon', () => {
    const { fixture } = mount(Host);
    const { overlay, same } = fixture.componentInstance;
    expect(overlay).toBe(same);
    expect(overlay().shownName('seat', 'Ada')).toBe('Ada');
    expect(overlay().current().size).toBe(0);
  });
});
