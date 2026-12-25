import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { ItemFolderField } from './item-folder-field';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemFolderField],
  template: `
    <qt-item-folder-field
      fieldId="folder"
      [folders]="[{ path: 'Tools/Lamps' }, { path: 'Books' }]"
      [value]="value()"
      rootLabel="Inventory (top level)"
      hint="Filing only."
      placeholder="e.g., Weapons/Edged"
      (changed)="value.set($event)"
    />
  `,
})
class Host {
  readonly value = signal('');
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;
const select = () => element.querySelector('select');
const box = () => element.querySelector('input');

beforeEach(async () => {
  ({ fixture, element } = mount(Host));
  await settle(fixture);
});
afterEach(clearBody);

async function choose(label: string) {
  const option = [...select()!.options].find((candidate) => candidate.textContent === label)!;
  select()!.value = option.value;
  select()!.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}

describe('ItemFolderField', () => {
  it('offers the root, every folder by its crumb, and New folder…', () => {
    expect([...select()!.options].map((option) => option.textContent)).toEqual([
      'Inventory (top level)',
      'Books',
      'Tools › Lamps',
      'New folder…',
    ]);
    expect(element.querySelector('label')!.htmlFor).toBe('folder');
  });

  it('files under the chosen folder, and offers one the tree does not list', async () => {
    await choose('Tools › Lamps');
    expect(fixture.componentInstance.value()).toBe('Tools/Lamps');
    fixture.componentInstance.value.set('Attic');
    await settle(fixture);
    expect(select()!.selectedOptions[0].textContent).toBe('Attic');
  });

  it('New folder… takes a typed path; Pick and Escape go back to the list', async () => {
    await choose('New folder…');
    expect(document.activeElement).toBe(box());
    box()!.value = 'Weapons';
    box()!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(fixture.componentInstance.value()).toBe('Weapons');
    await settle(fixture);
    byText('Pick').click();
    await settle(fixture);
    expect(select()!.value).toBe('Weapons');
    await choose('New folder…');
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    pressKey('Escape', box()!);
    document.removeEventListener('keydown', outer);
    await settle(fixture);
    expect(outer).not.toHaveBeenCalled();
    expect(select()).toBeTruthy();
  });
});
