import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { TagVisualStyle } from '@/lib/schemas/types';
import { mergeWithDefaultTagStyle } from '@/lib/tags/styles';

import { TagStyles } from '../data/tag-styles';
import { clearBody, mount, settle } from '../testing/dom';
import { TagBadge } from './tag-badge';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TagBadge],
  template: `<div (click)="outer = outer + 1" (keydown)="outer = outer" role="presentation">
    <qt-tag-badge [tag]="{ id: 't', name: 'Villains' }" [styleOverride]="override()" [removable]="removable()" size="sm" (removed)="removed = removed + 1" />
  </div>`,
})
class Host {
  readonly override = signal<Partial<TagVisualStyle> | undefined>(undefined);
  readonly removable = signal(false);
  outer = 0;
  removed = 0;
}

describe('qt-tag-badge', () => {
  const own = signal<Partial<TagVisualStyle>>({});
  const render = () => mount(Host, [{ provide: TagStyles, useValue: { styleFor: () => mergeWithDefaultTagStyle(own()) } }]);
  const badge = () => document.querySelector<HTMLElement>('.qt-tag-badge')!;
  afterEach(clearBody);

  it('wears the tag’s own style, and follows it', async () => {
    own.set({ foregroundColor: '#ff0000', bold: true });
    const { fixture } = render();
    expect([...badge().classList].sort()).toEqual(['font-bold', 'qt-tag-badge', 'qt-tag-badge-sm']);
    expect(badge().style.color).toBe('rgb(255, 0, 0)');
    own.set({ italic: true });
    await settle(fixture);
    expect(badge().classList.contains('italic')).toBe(true);
  });

  it('an icon alone keeps the name in the tooltip; with no icon the name stays', async () => {
    const { fixture } = render();
    fixture.componentInstance.override.set({ emoji: '🦹', emojiOnly: true });
    await settle(fixture);
    expect(badge().title).toBe('Villains');
    expect(badge().textContent?.trim()).toBe('🦹');
    fixture.componentInstance.override.set({ emojiOnly: true });
    await settle(fixture);
    expect(badge().textContent?.trim()).toBe('Villains');
  });

  it('its remove button is named for the tag and keeps the click to itself', async () => {
    const { fixture } = render();
    expect(badge().querySelector('button')).toBeNull();
    fixture.componentInstance.removable.set(true);
    await settle(fixture);
    const remove = badge().querySelector('button')!;
    expect(remove.getAttribute('aria-label')).toBe('Remove Villains tag');
    remove.click();
    expect([fixture.componentInstance.removed, fixture.componentInstance.outer]).toEqual([1, 0]);
  });
});
