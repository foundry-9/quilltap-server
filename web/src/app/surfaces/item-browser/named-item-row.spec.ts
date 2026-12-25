import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../../testing/dom';
import { NamedItemChips, NamedItemGlyph, NamedItemRow, type NamedItem, type NamedItemRowActions } from './named-item-row';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NamedItemChips, NamedItemGlyph, NamedItemRow],
  template: `
    <qt-named-item-row
      [item]="item()"
      [family]="family"
      [manageable]="manageable()"
      [actions]="actions()"
      [selection]="selection()"
      [detail]="detail()"
      [borrowedLabel]="borrowed()"
    >
      @if (glyph()) {
        <ng-container qtNamedItemGlyph><b>G</b></ng-container>
      }
      @if (chips()) {
        <ng-container qtNamedItemChips><span class="qt-badge">worn</span></ng-container>
      }
    </qt-named-item-row>
  `,
})
class Host {
  readonly item = signal<NamedItem>({ name: 'The Gilded Heron', aliases: ['the Heron', 'the old bar'], imageFileId: null });
  readonly family = {
    rowTestId: 'atlas-row',
    folderCrumbTestId: 'atlas-crumb',
    openTestId: 'atlas-open',
    pictureNoun: 'picture',
    placeholderIcon: 'atlas',
    tierNoun: 'atlas',
  } as const;
  readonly manageable = signal(true);
  readonly calls: string[] = [];
  private readonly note = (what: string) => (item: NamedItem) => void this.calls.push(`${what} ${item.name}`);
  readonly base: NamedItemRowActions<NamedItem> = {
    edit: this.note('edit'),
    duplicate: this.note('duplicate'),
    moveToFolder: this.note('move'),
    copyToFolder: this.note('copy'),
    transfer: (item, mode) => this.note(`transfer-${mode}`)(item),
    toggleArchived: this.note('archive'),
    remove: this.note('remove'),
  };
  readonly actions = signal(this.base);
  readonly selection = signal<{ selected: boolean; toggle: (item: NamedItem) => void } | undefined>(undefined);
  readonly detail = signal<string | null>(null);
  readonly borrowed = signal<string | null>(null);
  readonly glyph = signal(false);
  readonly chips = signal(false);
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
async function show(change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
}
const row = () => element.querySelector<HTMLElement>('[data-testid="atlas-row"]')!;
async function menu(): Promise<HTMLButtonElement[]> {
  row().querySelector<HTMLElement>('[aria-haspopup="menu"]')!.click();
  await settle(fixture);
  return [...element.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
}

afterEach(clearBody);

describe('NamedItemRow', () => {
  it('draws the name, its aliases and the family’s icon, and no chips when there are none', async () => {
    await show();
    expect(row().textContent).toContain('also the Heron, the old bar');
    expect(row().querySelector('[data-testid="item-thumbnail-placeholder"] .qt-icon')!.getAttribute('data-icon')).toBe('atlas');
    expect(row().querySelector('.mt-0\\.5')).toBeNull();
    expect(element.querySelector('qt-named-item-row')!.className).toBe('block');
  });

  it('draws the item’s glyph in place of the icon, a line of detail and the chips', async () => {
    await show((host) => {
      host.glyph.set(true);
      host.chips.set(true);
      host.detail.set('  A bar by the canal. ');
      host.borrowed.set('Project: The Quest');
      host.item.update((item) => ({ ...item, archivedAt: '2026-01-01' }));
    });
    expect(row().querySelector('[data-testid="item-thumbnail-placeholder"]')!.textContent).toBe('G');
    expect(row().querySelector('[title="A bar by the canal."]')).toBeTruthy();
    expect([...row().querySelectorAll('.qt-badge')].map((chip) => chip.textContent)).toEqual(['Project: The Quest', 'archived', 'worn']);
    expect(row().classList).toContain('qt-item-row-archived');
  });

  it('a picture is a named button where it can be opened, else an image with a name', async () => {
    const openImage = vi.fn();
    await show((host) => host.item.update((item) => ({ ...item, imageFileId: 'f1' })));
    expect(row().querySelector('img')!.alt).toBe('Picture of The Gilded Heron');
    fixture.componentInstance.actions.set({ ...fixture.componentInstance.base, openImage });
    await settle(fixture);
    const open = row().querySelector<HTMLElement>('[data-testid="atlas-open"]')!;
    expect(open.getAttribute('aria-label')).toBe('View the picture of The Gilded Heron full size');
    expect(open.querySelector('img')!.alt).toBe('');
    open.click();
    expect(openImage).toHaveBeenCalledTimes(1);
  });

  it('offers every gesture on its own tier, and only the copy from another', async () => {
    await show();
    const items = await menu();
    expect(items.map((item) => item.textContent)).toEqual([
      'Edit',
      'Duplicate',
      'Move to folder…',
      'Copy to folder…',
      'Move to another atlas…',
      'Copy to another atlas…',
      'Archive',
      'Delete',
    ]);
    items[4].click();
    expect(fixture.componentInstance.calls).toEqual(['transfer-move The Gilded Heron']);
    await settle(fixture);
    fixture.componentInstance.manageable.set(false);
    await settle(fixture);
    expect((await menu()).map((item) => item.textContent)).toEqual(['Copy to another atlas…']);
  });

  it('in select mode has a checkbox and holds its menu shut', async () => {
    const toggle = vi.fn();
    await show((host) => host.selection.set({ selected: true, toggle }));
    const box = row().querySelector<HTMLInputElement>('input')!;
    expect(box.getAttribute('aria-label')).toBe('Select The Gilded Heron');
    expect(box.checked).toBe(true);
    box.click();
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(row().querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!.disabled).toBe(true);
  });
});
