import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { clearBody, mount, settle } from '../../testing/dom';
import { AtlasEntryRow, type AtlasRowActions } from './atlas-entry-row';
import { CONVERTIBLE, LIGHTHOUSE, PROJECT, entry } from './atlas-fixtures';

// Mirrors `__tests__/unit/components/atlas/atlas-entry-row.test.tsx`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasEntryRow],
  template: `<qt-atlas-entry-row [entry]="entry()" [manageable]="manageable()" [actions]="actions()" [selection]="selection()" />`,
})
class Host {
  readonly entry = signal<AtlasEntryWithOrigin>(CONVERTIBLE);
  readonly manageable = signal(true);
  readonly openImage = vi.fn();
  private readonly base: AtlasRowActions = {
    edit: vi.fn(),
    duplicate: vi.fn(),
    moveToFolder: vi.fn(),
    copyToFolder: vi.fn(),
    transfer: vi.fn(),
    toggleArchived: vi.fn(),
    remove: vi.fn(),
  };
  readonly actions = signal<AtlasRowActions>({ ...this.base, openImage: this.openImage });
  readonly selection = signal<{ selected: boolean; toggle: () => void } | undefined>(undefined);
  withoutOpening() {
    this.actions.set(this.base);
  }
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
async function show(change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
}
const opener = () => element.querySelector<HTMLElement>('[data-testid="atlas-entry-picture-open"]');
const placeholder = () => element.querySelector('[data-testid="item-thumbnail-placeholder"]')!;

afterEach(clearBody);

describe('AtlasEntryRow', () => {
  it('opens the current picture full screen, borrowed and in select mode too', async () => {
    await show((host) => {
      host.manageable.set(false);
      host.entry.set({ ...CONVERTIBLE, origin: PROJECT });
      host.selection.set({ selected: false, toggle: () => {} });
    });
    expect(opener()!.getAttribute('aria-label')).toBe('View the picture of Convertible full size');
    expect(opener()!.querySelector('img')!.getAttribute('src')).toBe('/api/v1/files/f1?action=thumbnail');
    opener()!.click();
    expect(fixture.componentInstance.openImage).toHaveBeenCalledOnce();
    expect(element.querySelector('.qt-badge-wardrobe-shared')!.textContent).toBe('Project: The Quest');
  });

  it('is a plain named picture without the action', async () => {
    await show((host) => host.withoutOpening());
    expect(opener()).toBeNull();
    expect(element.querySelector('img')!.alt).toBe('Picture of Convertible');
  });

  it('the picture leads; without one the glyph stands in; without either, the atlas icon', async () => {
    const svg = '<svg><circle r="2" fill="#ff0000"/></svg>';
    await show((host) => host.entry.set({ ...CONVERTIBLE, emoji: '🚗', svg }));
    expect(element.querySelector('[data-glyph]')).toBeNull();
    fixture.componentInstance.entry.set(entry('car', { emoji: '🚗', svg }));
    await settle(fixture);
    expect(placeholder().querySelector('[data-glyph="image"]')).toBeTruthy();
    fixture.componentInstance.entry.set(entry('car', { emoji: '🚗' }));
    await settle(fixture);
    expect(placeholder().querySelector('[data-glyph="emoji"]')!.textContent).toBe('🚗');
    fixture.componentInstance.entry.set(entry('car'));
    await settle(fixture);
    expect(placeholder().querySelector('[data-glyph]')).toBeNull();
    expect(placeholder().querySelector('qt-icon')).toBeTruthy();
    expect(opener()).toBeNull();
  });

  it('says what it looks like, and that it is always on', async () => {
    await show();
    // The margin alone parts them, as in React.
    expect(element.querySelector('[title="Convertible"]')!.textContent!.trim()).toBe('Convertiblealso lander');
    expect(element.textContent).toContain('A cream 1930s roadster');
    fixture.componentInstance.entry.set(LIGHTHOUSE);
    await settle(fixture);
    expect(element.textContent).toContain('Always on · White, with a red band');
    fixture.componentInstance.entry.set({ ...LIGHTHOUSE, graphicPrompt: null });
    await settle(fixture);
    expect(element.querySelector('[title="Always on"]')!.textContent).toBe('Always on');
  });
});
