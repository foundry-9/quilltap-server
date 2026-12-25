import { ChangeDetectionStrategy, Component, ElementRef, signal, viewChild } from '@angular/core';

import { clearBody, mount, pressMouse, settle } from '../testing/dom';
import { TypeaheadMenu, typeaheadOptionId, type TypeaheadRow } from './typeahead-menu';

const ROWS: TypeaheadRow[] = [
  { key: 'a', glyph: '🏮', label: 'lantern', detail: ':lantern:' },
  { key: 'b', label: 'ottoline vance' },
  { key: 'c', glyph: '🗝️', label: 'key' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TypeaheadMenu],
  template: `
    <div #editor contenteditable="true" data-testid="editor"></div>
    <div #anchor data-testid="anchor"></div>
    @if (open()) {
      <qt-typeahead-menu
        [anchor]="anchorElement()"
        [rows]="rows()"
        [selectedIndex]="selectedIndex()"
        emptyLabel="No emoji found"
        listboxId="menu-1"
        [menuClass]="menuClass()"
        [activeDescendantTarget]="wired() ? editorElement() : null"
        (selected)="picked.set($event)"
        (highlighted)="hovered.set($event)"
      />
    }
  `,
})
class Host {
  private readonly anchor = viewChild.required<ElementRef<HTMLElement>>('anchor');
  private readonly editor = viewChild.required<ElementRef<HTMLElement>>('editor');
  readonly anchorElement = () => this.anchor().nativeElement;
  readonly editorElement = () => this.editor().nativeElement;
  readonly open = signal(true);
  readonly rows = signal<TypeaheadRow[]>(ROWS);
  readonly selectedIndex = signal<number | null>(0);
  readonly menuClass = signal('');
  readonly wired = signal(false);
  readonly picked = signal<number | null>(null);
  readonly hovered = signal<number | null>(null);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TypeaheadMenu],
  template: `
    @if (mounted()) {
      <qt-typeahead-menu [anchor]="anchor" [rows]="[]" [selectedIndex]="null" emptyLabel="Nothing" listboxId="menu-2" />
    }
  `,
})
class Elsewhere {
  /** An anchor on the window, outside this component's element, as the emoji field's is. */
  readonly anchor = document.createElement('div');
  readonly mounted = signal(true);
}

describe('qt-typeahead-menu', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  async function start(set: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    const host = mounted.fixture.componentInstance;
    set(host);
    await settle(mounted.fixture);
    const anchor = mounted.element.querySelector<HTMLElement>('[data-testid="anchor"]')!;
    const editor = mounted.element.querySelector<HTMLElement>('[data-testid="editor"]')!;
    const menu = () => document.querySelector<HTMLElement>('[role="listbox"]');
    const options = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    return { ...mounted, host, anchor, editor, menu, options };
  }

  it('derives an option id from the listbox id and the index', () => {
    expect(typeaheadOptionId('menu-1', 2)).toBe('menu-1-option-2');
  });

  it('draws the listbox inside the anchor, one option per row', async () => {
    const { anchor, menu, options } = await start();

    expect(menu()!.parentElement).toBe(anchor);
    expect(menu()!.className).toBe('qt-typeahead-menu');
    expect(menu()!.id).toBe('menu-1');
    expect(options().map((option) => option.id)).toEqual(['menu-1-option-0', 'menu-1-option-1', 'menu-1-option-2']);
    // An option is named by the text it shows, never by an `aria-label` that leaves the detail out (WCAG 2.5.3).
    expect(options().map((option) => option.getAttribute('aria-label'))).toEqual([null, null, null]);
    expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    expect(options()[0]!.className).toBe('qt-typeahead-option qt-typeahead-option-active');
    expect(options()[1]!.className).toBe('qt-typeahead-option');

    const [first, second] = options();
    const glyph = first!.querySelector('.qt-typeahead-option-glyph')!;
    expect(glyph.textContent).toBe('🏮');
    expect(glyph.getAttribute('aria-hidden')).toBe('true');
    expect(first!.querySelector('.qt-typeahead-option-label')!.textContent).toBe('lantern');
    expect(first!.querySelector('.qt-typeahead-option-detail')!.textContent).toBe(':lantern:');
    // A row with neither glyph nor detail draws neither.
    expect(second!.querySelector('.qt-typeahead-option-glyph')).toBeNull();
    expect(second!.querySelector('.qt-typeahead-option-detail')).toBeNull();
    // An option is a pointer affordance, never a tab stop.
    expect(first!.hasAttribute('tabindex')).toBe(false);
  });

  it('moves the active option with the selected index, and has none for null', async () => {
    const { fixture, host, options } = await start();
    host.selectedIndex.set(2);
    await settle(fixture);
    expect(options().map((option) => option.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true']);
    expect(options()[2]!.classList.contains('qt-typeahead-option-active')).toBe(true);
    expect(options()[0]!.classList.contains('qt-typeahead-option-active')).toBe(false);

    host.selectedIndex.set(null);
    await settle(fixture);
    expect(options().some((option) => option.classList.contains('qt-typeahead-option-active'))).toBe(false);
  });

  it('shows the empty label when there are no rows', async () => {
    const { menu, options } = await start((host) => host.rows.set([]));
    expect(options()).toHaveLength(0);
    const empty = menu()!.querySelector('.qt-typeahead-empty')!;
    expect(empty.textContent).toBe('No emoji found');
  });

  it('adds the extra menu class beside the surface class', async () => {
    const { menu } = await start((host) => host.menuClass.set('qt-typeahead-menu-wide'));
    expect([...menu()!.classList].sort()).toEqual(['qt-typeahead-menu', 'qt-typeahead-menu-wide']);
  });

  it('reports a press as a selection without taking focus, and a hover as a highlight', async () => {
    const { host, editor, options } = await start();
    editor.focus();

    const press = pressMouse(options()[1]!);
    expect(press.defaultPrevented).toBe(true);
    expect(host.picked()).toBe(1);
    expect(document.activeElement).toBe(editor);

    options()[2]!.dispatchEvent(new MouseEvent('mousemove', { movementX: 1 }));
    expect(host.hovered()).toBe(2);
  });

  it('leaves the highlight alone when a row comes to lie under a pointer at rest', async () => {
    const { host, options } = await start();
    const row = options()[2]!;
    for (const type of ['mouseover', 'mouseenter', 'mousemove']) {
      const at = new MouseEvent(type, { bubbles: true });
      Object.defineProperties(at, { movementX: { value: 0 }, movementY: { value: 0 } });
      row.dispatchEvent(at);
    }
    expect(host.hovered()).toBeNull();
  });

  it('opens below and to the left when there is room, above and to the right when there is not', async () => {
    const { fixture, host, anchor, menu } = await start();
    expect(menu()!.getAttribute('data-placement')).toBe('below');
    expect(menu()!.getAttribute('data-align')).toBe('left');

    // An anchor at the bottom right of the window, as the Salon composer's caret is.
    vi.stubGlobal('innerHeight', 600);
    vi.stubGlobal('innerWidth', 800);
    anchor.getBoundingClientRect = () => ({ top: 560, bottom: 580, left: 700, right: 720 }) as DOMRect;
    Object.defineProperty(menu()!, 'offsetHeight', { configurable: true, value: 200 });
    Object.defineProperty(menu()!, 'offsetWidth', { configurable: true, value: 240 });
    host.rows.set(ROWS.slice(0, 2));
    await settle(fixture);
    expect(menu()!.getAttribute('data-placement')).toBe('above');
    expect(menu()!.getAttribute('data-align')).toBe('right');
  });

  it('keeps the keyboard row in view', async () => {
    const { fixture, host, options } = await start();
    const scrolled = vi.fn();
    options()[2]!.scrollIntoView = scrolled;
    host.selectedIndex.set(2);
    await settle(fixture);
    expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('makes the element that keeps focus advertise the active option, and clears it on closing', async () => {
    const { fixture, host, editor } = await start((h) => h.wired.set(true));
    expect(editor.getAttribute('aria-activedescendant')).toBe('menu-1-option-0');
    expect(editor.getAttribute('aria-controls')).toBe('menu-1');
    expect(editor.getAttribute('aria-expanded')).toBe('true');

    host.selectedIndex.set(1);
    await settle(fixture);
    expect(editor.getAttribute('aria-activedescendant')).toBe('menu-1-option-1');

    host.selectedIndex.set(null);
    await settle(fixture);
    expect(editor.hasAttribute('aria-activedescendant')).toBe(false);

    host.selectedIndex.set(0);
    await settle(fixture);
    host.open.set(false);
    await settle(fixture);
    expect(editor.hasAttribute('aria-activedescendant')).toBe(false);
    expect(editor.hasAttribute('aria-controls')).toBe(false);
    expect(editor.hasAttribute('aria-expanded')).toBe(false);
  });

  it('leaves an element it was not given alone', async () => {
    const { editor } = await start();
    expect(editor.hasAttribute('aria-activedescendant')).toBe(false);
    expect(editor.hasAttribute('aria-expanded')).toBe(false);
  });

  it('goes when it closes', async () => {
    const { fixture, host, menu } = await start();
    host.open.set(false);
    await settle(fixture);
    expect(menu()).toBeNull();
  });

  it('is removed from an anchor outside its owner when the owner is destroyed with it open', async () => {
    const { fixture } = mount(Elsewhere);
    const anchor = fixture.componentInstance.anchor;
    document.body.appendChild(anchor);
    await settle(fixture);
    expect(anchor.querySelector('[role="listbox"]')).not.toBeNull();

    fixture.destroy();
    expect(anchor.querySelector('[role="listbox"]')).toBeNull();
  });
});
