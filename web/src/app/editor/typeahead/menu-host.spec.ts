import { EnvironmentInjector, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { TypeaheadMenuHost, type TypeaheadMenuModel } from './menu-host';

describe('TypeaheadMenuHost', () => {
  let target: HTMLElement;
  let host: TypeaheadMenuHost;
  const selected: number[] = [];
  const highlighted: number[] = [];
  const box = { left: 40, top: 60, width: 30, height: 18 };

  const model = (changes: Partial<TypeaheadMenuModel> = {}): TypeaheadMenuModel => ({
    rows: [
      { key: 'a', glyph: '@', label: 'Arabella', detail: 'in this chat' },
      { key: 'b', icon: 'file', label: 'outline.md' },
    ],
    selectedIndex: 0,
    emptyLabel: 'Nothing here',
    listboxId: 'spec-listbox',
    menuClass: '',
    ...changes,
  });

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    target = document.createElement('div');
    document.body.appendChild(target);
    selected.length = 0;
    highlighted.length = 0;
    host = new TypeaheadMenuHost({
      injector: TestBed.inject(EnvironmentInjector),
      target,
      selected: (index) => selected.push(index),
      highlighted: (index) => highlighted.push(index),
    });
  });

  afterEach(() => {
    host.hide();
    clearBody();
  });

  const menu = () => document.querySelector<HTMLElement>('.qt-typeahead-menu');
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('.qt-typeahead-menu [role="option"]'));

  it('draws the menu at once, in a fixed anchor over the trigger', () => {
    expect(host.isOpen).toBe(false);
    host.show(model(), box);

    expect(host.isOpen).toBe(true);
    expect(menu()!.id).toBe('spec-listbox');
    expect(rows().map((row) => row.querySelector('.qt-typeahead-option-label')!.textContent!.trim())).toEqual(['Arabella', 'outline.md']);
    const anchor = document.querySelector<HTMLElement>('qt-typeahead-menu')!.parentElement!;
    expect(anchor.style.position).toBe('fixed');
    expect([anchor.style.left, anchor.style.top, anchor.style.width, anchor.style.height]).toEqual(['40px', '60px', '30px', '18px']);

    host.place({ ...box, left: 90 });
    expect(anchor.style.left).toBe('90px');
  });

  it('draws a text glyph as text and an icon as the icon element', () => {
    host.show(model(), box);

    const [first, second] = rows().map((row) => row.querySelector('.qt-typeahead-option-glyph')!);
    expect(first.textContent!.trim()).toBe('@');
    expect(first.querySelector('.qt-icon')).toBeNull();
    const icon = second.querySelector('.qt-icon')!;
    expect(icon.className).toBe('qt-icon w-4 h-4');
    expect(icon.getAttribute('data-icon')).toBe('file');
    expect(icon.getAttribute('aria-hidden')).toBe('true');

    // Drawn again, the icon is not doubled, and follows its row.
    host.show(model({ rows: [{ key: 'b', icon: 'wrench', label: 'outline.md' }] }), box);
    const icons = document.querySelectorAll('.qt-typeahead-menu .qt-icon');
    expect(icons).toHaveLength(1);
    expect(icons[0].getAttribute('data-icon')).toBe('wrench');
  });

  it('points the editable at the menu while it is open, and stops when it closes', () => {
    host.show(model({ selectedIndex: 1 }), box);

    expect(target.getAttribute('aria-controls')).toBe('spec-listbox');
    expect(target.getAttribute('aria-expanded')).toBe('true');
    expect(target.getAttribute('aria-activedescendant')).toBe(rows()[1].id);

    host.hide();
    expect(host.isOpen).toBe(false);
    expect(menu()).toBeNull();
    expect(document.querySelector('qt-typeahead-menu')).toBeNull();
    expect(target.hasAttribute('aria-controls')).toBe(false);
    expect(target.hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('says what it is told when it lists nothing', () => {
    host.show(model({ rows: [], selectedIndex: null }), box);

    expect(rows()).toHaveLength(0);
    expect(menu()!.querySelector('.qt-typeahead-empty')!.textContent!.trim()).toBe('Nothing here');
  });

  it('reports a press and the pointer, and never takes focus from the editable', () => {
    host.show(model(), box);

    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    rows()[1].dispatchEvent(press);
    rows()[1].dispatchEvent(new MouseEvent('mousemove', { movementX: 1 }));

    expect(selected).toEqual([1]);
    expect(highlighted).toEqual([1]);
    expect(press.defaultPrevented).toBe(true);

    const elsewhere = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    menu()!.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(true);
  });

  it('takes the extra class of a wider menu', () => {
    host.show(model({ menuClass: 'qt-typeahead-menu-documents' }), box);

    expect(menu()!.classList.contains('qt-typeahead-menu-documents')).toBe(true);
  });
});
