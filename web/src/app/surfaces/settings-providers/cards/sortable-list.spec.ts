import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../../testing/dom';
import { SortableHandle, SortableItem, SortableList, movedTo, nearestIndex } from './sortable-list';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SortableHandle, SortableItem, SortableList],
  template: `
    <qt-sortable-list (reordered)="orders.push($event); ids.set($event)">
      @for (id of ids(); track id) {
        <div [qtSortableItem]="id" [attr.data-id]="id">
          <button type="button" qtSortableHandle [attr.aria-label]="'Move ' + id">⋮</button>
        </div>
      }
    </qt-sortable-list>
  `,
})
class Host {
  readonly ids = signal(['a', 'b', 'c']);
  readonly orders: string[][] = [];
}

const HEIGHT = 40;
const STRIDE = 50;

describe('qt-sortable-list', () => {
  function render() {
    const { fixture, element } = mount(Host);
    // jsdom lays nothing out: stand the items in a column.
    element.querySelectorAll<HTMLElement>('[data-id]').forEach((item) => {
      item.getBoundingClientRect = () => {
        const index = fixture.componentInstance.ids().indexOf(item.dataset['id']!);
        return new DOMRect(0, index * STRIDE, 200, HEIGHT);
      };
    });
    const item = (id: string) => element.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
    const handle = (id: string) => item(id).querySelector('button')!;
    const said = () => element.querySelector('[role="status"]')!.textContent;
    const pointer = (kind: string, target: EventTarget, y: number, init: PointerEventInit = {}) =>
      target.dispatchEvent(new PointerEvent(kind, { bubbles: true, cancelable: true, isPrimary: true, button: 0, clientX: 5, clientY: y, ...init }));
    /** The press is heard by the document only from the next event on. */
    const key = async (code: string, target: EventTarget = document) => {
      const event = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      await new Promise((resolve) => setTimeout(resolve));
      await settle(fixture);
      return event;
    };
    return { fixture, host: fixture.componentInstance, item, handle, said, pointer, key, element };
  }
  beforeEach(() => {
    globalThis.PointerEvent ??= class extends MouseEvent {
      readonly isPrimary: boolean;
      constructor(kind: string, init: PointerEventInit = {}) {
        super(kind, init);
        this.isPrimary = init.isPrimary ?? false;
      }
    } as unknown as typeof PointerEvent;
  });
  afterEach(() => clearBody());

  it('moves an item to where it was dropped, once the pointer has gone far enough to be a drag', async () => {
    const { fixture, host, handle, item, pointer, said } = render();
    pointer('pointerdown', handle('a'), 20);
    pointer('pointermove', document, 26);
    await settle(fixture);
    expect(said()).toBe('');
    pointer('pointermove', document, 80);
    await settle(fixture);
    expect(handle('a').getAttribute('aria-pressed')).toBe('true');
    expect(item('a').style.transform).toBe('translate3d(0px, 60px, 0px)');
    expect(item('b').style.transform).toBe(`translate3d(0px, ${-STRIDE}px, 0px)`);
    expect(item('c').style.transform).toBe('');
    expect(said()).toBe('Draggable item a was moved over droppable area b.');
    pointer('pointerup', document, 80);
    await settle(fixture);
    expect(host.orders).toEqual([['b', 'a', 'c']]);
    expect(said()).toBe('Draggable item a was dropped over droppable area b');
    expect(item('b').style.transform).toBe('');
  });

  it('a press that goes nowhere, or a second finger, moves nothing', async () => {
    const { fixture, host, handle, pointer } = render();
    pointer('pointerdown', handle('a'), 20);
    pointer('pointerup', document, 20);
    pointer('pointermove', document, 200);
    pointer('pointerdown', handle('a'), 20, { isPrimary: false });
    pointer('pointermove', document, 200);
    pointer('pointerup', document, 200);
    await settle(fixture);
    expect(host.orders).toEqual([]);
  });

  it('is worked from the keyboard, and says each step', async () => {
    const { host, handle, said, key, element, item } = render();
    expect(handle('a').getAttribute('aria-describedby')).toBe(element.querySelector('[hidden]')!.id);
    expect(handle('a').getAttribute('aria-roledescription')).toBe('sortable');
    // The item is not a button around its handle (#854).
    expect(item('a').hasAttribute('role')).toBe(false);
    expect(item('a').hasAttribute('tabindex')).toBe(false);
    expect((await key('Space', handle('a'))).defaultPrevented).toBe(true);
    expect(said()).toBe('Draggable item a was moved over droppable area a.');
    await key('ArrowUp');
    await key('ArrowDown');
    await key('ArrowDown');
    expect(said()).toBe('Draggable item a was moved over droppable area c.');
    await key('ArrowDown');
    await key('Enter');
    expect(host.orders).toEqual([['b', 'c', 'a']]);
  });

  it('puts the item back on Escape, and keeps the key to itself', async () => {
    const { host, handle, said, key } = render();
    await key('Enter', handle('b'));
    await key('ArrowUp');
    expect((await key('Escape')).defaultPrevented).toBe(true);
    expect(said()).toBe('Dragging was cancelled. Draggable item b was dropped.');
    await key('ArrowUp');
    expect(host.orders).toEqual([]);
  });

  it('reports nothing for an item dropped in its own place', async () => {
    const { host, handle, key } = render();
    await key('Space', handle('b'));
    await key('Space');
    expect(host.orders).toEqual([]);
  });

  it('nearestIndex and movedTo', () => {
    const rects = [0, 50, 100].map((y) => new DOMRect(0, y, 10, 40));
    expect(nearestIndex(rects, 0, { x: 0, y: 24 })).toBe(0);
    expect(nearestIndex(rects, 0, { x: 0, y: 26 })).toBe(1);
    expect(nearestIndex(rects, 2, { x: 0, y: -500 })).toBe(0);
    expect(movedTo(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(movedTo(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
});
