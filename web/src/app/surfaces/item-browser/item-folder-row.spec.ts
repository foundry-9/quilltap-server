import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import type { MenuEntryLike } from './item-action-menu';
import { ItemFolderRow } from './item-folder-row';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemFolderRow],
  template: `
    <qt-item-folder-row
      [row]="{ path: 'Dress/Formal', name: 'Formal', itemCount: 2 }"
      [renamable]="renamable()"
      [deletable]="deletable()"
      [rename]="rename"
      [extraEntries]="extra()"
      [tile]="tile()"
      testId="row"
      (opened)="opened()"
      (deleteChosen)="deleted()"
    />
  `,
})
class Host {
  readonly renamable = signal(true);
  readonly deletable = signal(true);
  readonly tile = signal(false);
  readonly extra = signal<MenuEntryLike[] | undefined>(undefined);
  readonly rename = vi.fn(async (_name: string) => true);
  readonly opened = vi.fn();
  readonly deleted = vi.fn();
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;

async function show(change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  change(fixture.componentInstance);
  await settle(fixture);
}

const menuButton = () => element.querySelector<HTMLButtonElement>('[aria-label="Folder actions for Formal"]');
const box = () => element.querySelector<HTMLInputElement>('input');
const choose = async (action: string) => {
  menuButton()!.click();
  await settle(fixture);
  element.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!.click();
  await settle(fixture);
};
const type = (value: string) => {
  box()!.value = value;
  box()!.dispatchEvent(new Event('input', { bubbles: true }));
};

afterEach(clearBody);

describe('ItemFolderRow', () => {
  it('draws the folder, counts what is in it and opens it', async () => {
    await show();
    const row = element.querySelector('[data-testid="row"]')!;
    expect(row.className).toBe('qt-card-interactive py-2 px-3 flex items-center gap-2');
    expect(row.textContent).toContain('2 items');
    row.querySelector('button')!.click();
    expect(fixture.componentInstance.opened).toHaveBeenCalledTimes(1);
  });

  it('has a block host, so the list can space it', async () => {
    await show();
    expect(element.querySelector('qt-item-folder-row')!.className).toBe('block');
  });

  it('offers no menu where folders are not managed', async () => {
    await show((host) => { host.renamable.set(false); host.deletable.set(false); });
    expect(menuButton()).toBeNull();
  });

  it('offers Delete without Rename where a folder may go and not change', async () => {
    await show((host) => { host.renamable.set(false); host.extra.set([{ key: 'move', label: 'Move to…' }]); });
    menuButton()!.click();
    await settle(fixture);
    expect([...element.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(['Move to…', 'Delete']);
  });

  it('puts extra entries between Rename and Delete', async () => {
    await show((host) => host.extra.set([{ key: 'copy', label: 'Copy to…' }]));
    menuButton()!.click();
    await settle(fixture);
    expect([...element.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual([
      'Rename',
      'Copy to…',
      'Delete',
    ]);
  });

  it('asks for a delete', async () => {
    await show();
    await choose('delete');
    expect(fixture.componentInstance.deleted).toHaveBeenCalledTimes(1);
  });

  it('renames in place with Enter, once, though taking the box away blurs it', async () => {
    await show();
    await choose('rename');
    expect(document.activeElement).toBe(box());
    expect(box()!.getAttribute('aria-label')).toBe('Rename folder Formal');
    expect(box()!.value).toBe('Formal');
    type('  Evening ');
    const field = box()!;
    pressKey('Enter', field);
    await settle(fixture);
    expect(box()).toBeNull();
    field.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(fixture.componentInstance.rename.mock.calls).toEqual([['Evening']]);
  });

  it('sends one rename when the box is left before the answer, and can try again if it is refused', async () => {
    const answers: ((renamed: boolean) => void)[] = [];
    await show((host) => host.rename.mockImplementation(() => new Promise((resolve) => answers.push(resolve))));
    const { rename } = fixture.componentInstance;
    await choose('rename');
    type('Evening');
    pressKey('Enter', box()!);
    box()!.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(rename).toHaveBeenCalledTimes(1);

    answers[0](false);
    await settle(fixture);
    expect(box()!.value).toBe('Evening');
    pressKey('Enter', box()!);
    expect(rename).toHaveBeenCalledTimes(2);
    answers[1](true);
    await settle(fixture);
    expect(box()).toBeNull();
    expect(rename).toHaveBeenCalledTimes(2);
  });

  describe.each([
    ['row', false],
    ['tile', true],
  ])('while a rename from its %s is being saved', (_where, tile) => {
    let answers: ((renamed: boolean) => void)[];
    const answer = async (renamed: boolean) => {
      answers.shift()!(renamed);
      await settle(fixture);
    };

    beforeEach(async () => {
      answers = [];
      await show((host) => {
        host.tile.set(tile);
        host.extra.set([{ key: 'copy', label: 'Copy to…' }]);
        host.rename.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
      });
      await choose('rename');
      expect(box()!.readOnly).toBe(false);
      type('Evening');
      pressKey('Enter', box()!);
      await settle(fixture);
    });

    it('holds the box read-only with its focus, and frees it for another name if refused', async () => {
      expect(box()!.readOnly).toBe(true);
      expect(box()!.disabled).toBe(false);
      expect(document.activeElement).toBe(box());

      await answer(false);
      expect(box()!.readOnly).toBe(false);
      type('Gala');
      pressKey('Enter', box()!);
      expect(fixture.componentInstance.rename.mock.calls).toEqual([['Evening'], ['Gala']]);
      await answer(true);
      expect(box()).toBeNull();
    });

    it.each([true, false])('does not offer Rename again after Escape until the answer (%s) arrives', async (renamed) => {
      const offered = () => [...element.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent);
      pressKey('Escape', box()!);
      await settle(fixture);
      expect(box()).toBeNull();
      menuButton()!.click();
      await settle(fixture);
      expect(offered()).toEqual(['Copy to…', 'Delete']);

      await answer(renamed);
      expect(box()).toBeNull();
      expect(offered()).toEqual(['Rename', 'Copy to…', 'Delete']);
      element.querySelector<HTMLButtonElement>('[data-action="rename"]')!.click();
      await settle(fixture);
      expect(box()!.readOnly).toBe(false);
      expect(box()!.value).toBe('Formal');
    });
  });

  it('keeps the box open when the rename is refused', async () => {
    await show((host) => host.rename.mockResolvedValue(false));
    await choose('rename');
    type('Evening');
    box()!.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(box()!.value).toBe('Evening');
  });

  it('Escape puts the name back and is not heard by what is around it', async () => {
    await show();
    await choose('rename');
    type('Evening');
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    pressKey('Escape', box()!);
    document.removeEventListener('keydown', outer);
    await settle(fixture);
    expect(box()).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    expect(fixture.componentInstance.rename).not.toHaveBeenCalled();
  });

  it('draws a tile whose menu sits beside its button', async () => {
    await show((host) => host.tile.set(true));
    const tile = element.querySelector<HTMLButtonElement>('[aria-label="Open folder Formal"]')!;
    expect(tile.getAttribute('title')).toBe('Dress/Formal');
    expect(tile.querySelector('.qt-gallery-caption-title')!.textContent).toBe('Formal');
    expect(tile.contains(menuButton())).toBe(false);
    tile.click();
    expect(fixture.componentInstance.opened).toHaveBeenCalledTimes(1);
    await choose('rename');
    expect(element.querySelector('.qt-gallery-caption')).toBeNull();
    expect(box()!.className).toBe('qt-input qt-input-sm w-full');
  });
});
