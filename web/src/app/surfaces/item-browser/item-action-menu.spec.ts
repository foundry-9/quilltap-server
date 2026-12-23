import { ChangeDetectionStrategy, Component, computed, signal, viewChild, type TemplateRef } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { ItemActionMenu, type MenuEntryLike, type MenuTrigger } from './item-action-menu';

// Mirrors `__tests__/unit/components/item-browser/item-action-menu.test.tsx`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu],
  template: `
    <p>elsewhere</p>
    <ng-template #rich><em>Top</em></ng-template>
    <qt-item-action-menu
      [entries]="drawn()"
      [label]="label()"
      [trigger]="trigger()"
      [disabled]="disabled()"
      [containerClass]="containerClass()"
    />
  `,
})
class Host {
  readonly rich = viewChild.required<TemplateRef<unknown>>('rich');
  readonly entries = signal<readonly MenuEntryLike[]>([]);
  readonly withRich = signal(false);
  readonly label = signal('More actions');
  readonly trigger = signal<MenuTrigger | undefined>(undefined);
  readonly disabled = signal(false);
  readonly containerClass = signal('');
  readonly drawn = computed(() => (this.withRich() ? [{ key: 'rich', label: this.rich() }] : this.entries()));
}

let fixture: ComponentFixture<Host>;
let element: HTMLElement;

async function show(entries: readonly MenuEntryLike[], change: (host: Host) => void = () => {}) {
  ({ fixture, element } = mount(Host));
  fixture.componentInstance.entries.set(entries);
  change(fixture.componentInstance);
  await settle(fixture);
}

const button = () => element.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-expanded]')!;
const menu = () => element.querySelector<HTMLElement>('[role="menu"]');
const items = () => [...element.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')];
const texts = () => items().map((item) => item.textContent);
const focused = () => document.activeElement?.textContent;
const open = async () => {
  button().click();
  await settle(fixture);
};
const press = async (key: string) => {
  pressKey(key);
  await settle(fixture);
};

afterEach(clearBody);

describe('ItemActionMenu', () => {
  it('drops falsy entries and draws nothing when none remain', async () => {
    await show([false, null, undefined]);
    expect(button()).toBeNull();
    fixture.componentInstance.entries.set([false, { key: 'edit', label: 'Edit' }]);
    await settle(fixture);
    await open();
    expect(texts()).toEqual(['Edit']);
  });

  it('is a menu button: ⋮, named and titled by its label', async () => {
    await show([{ key: 'edit', label: 'Edit' }], (host) => host.containerClass.set('h-full'));
    expect(button().textContent).toBe('⋮');
    expect(button().getAttribute('aria-label')).toBe('More actions');
    expect(button().getAttribute('title')).toBe('More actions');
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(button().className).toBe('qt-button-ghost qt-button-sm');
    expect(button().parentElement!.className).toBe('relative h-full');
    await open();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(menu()!.getAttribute('aria-label')).toBe('More actions');
  });

  it('focuses the first enabled entry and moves with the arrow keys, skipping disabled ones', async () => {
    await show([
      { key: 'a', label: 'Alpha', disabled: true },
      { key: 'b', label: 'Bravo' },
      { key: 'c', label: 'Charlie' },
      { key: 'd', label: 'Delta' },
    ]);
    await open();
    expect(focused()).toBe('Bravo');
    await press('ArrowDown');
    expect(focused()).toBe('Charlie');
    await press('End');
    expect(focused()).toBe('Delta');
    await press('ArrowDown');
    expect(focused()).toBe('Bravo');
    await press('ArrowUp');
    expect(focused()).toBe('Delta');
    await press('Home');
    expect(focused()).toBe('Bravo');
  });

  it('opens from the button with an arrow key', async () => {
    await show([{ key: 'edit', label: 'Edit' }]);
    button().focus();
    await press('ArrowDown');
    expect(focused()).toBe('Edit');
  });

  it('Escape closes it, gives focus back to the button and goes no further', async () => {
    await show([{ key: 'edit', label: 'Edit' }]);
    await open();
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    await press('Escape');
    document.removeEventListener('keydown', outer);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(outer).not.toHaveBeenCalled();
  });

  it('Tab and an outside press close it', async () => {
    await show([{ key: 'edit', label: 'Edit' }]);
    await open();
    await press('Tab');
    expect(menu()).toBeNull();
    await open();
    pressMouse(element.querySelector('p')!);
    await settle(fixture);
    expect(menu()).toBeNull();
  });

  it('runs the chosen entry once the menu is closed and the button has focus', async () => {
    const onSelect = vi.fn(() => expect(document.activeElement).toBe(button()));
    await show([{ key: 'delete', label: 'Delete', destructive: true, onSelect }]);
    await open();
    expect(items()[0].classList).toContain('qt-text-destructive');
    expect(items()[0].dataset['action']).toBe('delete');
    items()[0].click();
    await settle(fixture);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(menu()).toBeNull();
  });

  it('stays shut while disabled', async () => {
    await show([{ key: 'edit', label: 'Edit' }], (host) => host.disabled.set(true));
    expect(button().disabled).toBe(true);
  });

  describe('ticked entries', () => {
    const toggle = vi.fn();
    const entries: MenuEntryLike[] = [
      { key: 'edit', label: 'Edit' },
      { key: 'on', label: 'She/Her/Her', checked: true },
      { key: 'off', label: 'He/Him/His', checked: false, onSelect: () => toggle('off') },
      { key: 'locked', label: 'Everyone', checked: true, disabled: true },
      { key: 'delete', label: 'Delete' },
    ];

    it('are menuitemcheckboxes with a tick; the rest are left as they were', async () => {
      await show(entries);
      await open();
      const [edit, on, off] = items();
      expect(on.getAttribute('role')).toBe('menuitemcheckbox');
      expect(on.getAttribute('aria-checked')).toBe('true');
      expect(on.querySelector('[data-menu-tick]')!.textContent).toBe('✓');
      expect(off.getAttribute('aria-checked')).toBe('false');
      expect(off.querySelector('[data-menu-tick]')!.textContent).toBe('');
      expect(edit.getAttribute('role')).toBe('menuitem');
      expect(edit.hasAttribute('aria-checked')).toBe(false);
    });

    it('are walked by the arrow keys with the others, and run when chosen', async () => {
      await show(entries);
      await open();
      await press('ArrowDown');
      await press('ArrowDown');
      expect(focused()).toBe('He/Him/His');
      await press('ArrowDown');
      expect(focused()).toBe('Delete');
      items()[2].click();
      await settle(fixture);
      expect(toggle).toHaveBeenCalledWith('off');
      expect(menu()).toBeNull();
    });
  });

  describe('submenus', () => {
    const give = vi.fn();
    const entries: MenuEntryLike[] = [
      { key: 'edit', label: 'Edit' },
      {
        key: 'give',
        label: 'Give to…',
        children: [
          { key: 'give-a', label: 'Marcus', onSelect: () => give('Marcus') },
          { key: 'give-b', label: 'Oldwyn', onSelect: () => give('Oldwyn') },
        ],
      },
    ];

    it('drill into the children in place and run the one chosen', async () => {
      await show(entries);
      await open();
      expect(items()[1].getAttribute('aria-haspopup')).toBe('menu');
      items()[1].click();
      await settle(fixture);
      expect(texts()).toEqual(['‹ Back', 'Marcus', 'Oldwyn']);
      expect(menu()!.getAttribute('aria-label')).toBe('Give to…');
      expect(focused()).toContain('Back');
      items()[2].click();
      await settle(fixture);
      expect(give).toHaveBeenCalledWith('Oldwyn');
      expect(menu()).toBeNull();
    });

    it('→ opens one, ← returns to the entry that opened it', async () => {
      await show(entries);
      await open();
      await press('ArrowDown');
      await press('ArrowRight');
      expect(texts()).toEqual(['‹ Back', 'Marcus', 'Oldwyn']);
      await press('ArrowLeft');
      expect(texts()).toEqual(['Edit', 'Give to…›']);
      expect(focused()).toContain('Give to…');
    });

    it('are forgotten when the menu closes', async () => {
      await show(entries);
      await open();
      items()[1].click();
      await settle(fixture);
      await press('Escape');
      await open();
      expect(texts()).toEqual(['Edit', 'Give to…›']);
    });
  });

  it('shows a trigger in place of ⋮, named by what it shows', async () => {
    await show([{ key: 'clear', label: 'Clear all' }], (host) => {
      host.label.set('Reset the staged composition');
      host.trigger.set({ content: 'Reset…' });
    });
    expect(button().textContent).toBe('Reset…');
    expect(button().hasAttribute('aria-label')).toBe(false);
    expect(button().getAttribute('title')).toBe('Reset the staged composition');
    fixture.componentInstance.trigger.set({ content: '+', ariaLabel: 'Add', className: 'qt-button-secondary', title: 'Add one' });
    await settle(fixture);
    expect(button().getAttribute('aria-label')).toBe('Add');
    expect(button().className).toBe('qt-button-secondary');
    expect(button().getAttribute('title')).toBe('Add one');
  });

  it('draws a template label', async () => {
    await show([], (host) => host.withRich.set(true));
    await open();
    expect(items()[0].querySelector('em')!.textContent).toBe('Top');
  });
});
