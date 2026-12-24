import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  computed,
  contentChildren,
  inject,
  input,
  output,
  signal,
} from '@angular/core';

/** How far the pointer travels before a press on a handle is a drag. */
const ACTIVATION_DISTANCE = 8;
/** The band at the edge of the scrolling pane, as a share of it, where a drag scrolls. */
const SCROLL_BAND = 0.2;
/** Pixels scrolled per frame at the very edge. */
const SCROLL_SPEED = 30;

const HANDLE_START_KEYS = ['Space', 'Enter'];
const DROP_KEYS = ['Space', 'Enter', 'Tab'];

interface Point {
  x: number;
  y: number;
}

/** A drag under way. The rectangles are where the items stood when it began. */
interface Drag {
  id: string;
  from: number;
  over: number;
  rects: DOMRect[];
  /** How far the dragged item has moved from its place. */
  delta: Point;
}

const centre = (rect: DOMRect): Point => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });

/** The item whose centre is nearest the dragged one's. */
export function nearestIndex(rects: readonly DOMRect[], from: number, delta: Point): number {
  const at = centre(rects[from]!);
  let nearest = from;
  let least = Infinity;
  rects.forEach((rect, index) => {
    const other = centre(rect);
    const distance = Math.hypot(other.x - (at.x + delta.x), other.y - (at.y + delta.y));
    if (distance < least) {
      least = distance;
      nearest = index;
    }
  });
  return nearest;
}

/** The ids with one moved to another's place. */
export function movedTo(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

let nextListId = 0;

/**
 * A vertical list reordered by dragging a handle, or from the keyboard: Space
 * or Enter on a handle picks the item up, Up and Down move it, Space, Enter or
 * Tab drops it, Escape puts it back. It behaves, and speaks to a screen reader,
 * as the `@dnd-kit` list the old React UI used (pointer and keyboard sensors,
 * closest centre, vertical strategy, default instructions and announcements).
 *
 * The list holds no order of its own: it reports the new one with `reordered`,
 * and the items are drawn as the caller hands them back.
 *
 * @example
 * <qt-sortable-list (reordered)="save($event)">
 *   <div class="space-y-3">
 *     @for (one of rows(); track one.id) {
 *       <div [qtSortableItem]="one.id" class="relative">
 *         <button type="button" qtSortableHandle aria-label="Drag to reorder">⋮</button>
 *       </div>
 *     }
 *   </div>
 * </qt-sortable-list>
 */
@Component({
  selector: 'qt-sortable-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <ng-content />
    <div [id]="instructionsId" hidden>
      To pick up a draggable item, press the space bar. While dragging, use the arrow keys to move the item. Press space again to drop the item in its new position, or press escape to cancel.
    </div>
    <div class="sr-only" role="status" aria-live="assertive" aria-atomic="true">{{ announcement() }}</div>
  `,
})
export class SortableList {
  /** The ids in their new order, when an item was dropped in another's place. */
  readonly reordered = output<string[]>();

  readonly instructionsId = `qt-sortable-${++nextListId}`;
  readonly drag = signal<Drag | null>(null);
  protected readonly announcement = signal('');

  // The items are declared by the caller, inside its own loop.
  private readonly items = contentChildren(SortableItem, { descendants: true });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  /** Takes down the listeners of the drag, or of the press that may become one. */
  private release: () => void = () => undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
  }

  /** An item's place in the list as it is drawn. */
  indexOf(item: SortableItem): number {
    return this.items().indexOf(item);
  }

  /** A press on an item's handle: a drag once the pointer has moved far enough. */
  press(event: PointerEvent, id: string): void {
    if (!event.isPrimary || event.button !== 0 || this.drag()) return;
    this.release();
    const start: Point = { x: event.clientX, y: event.clientY };
    let pointer = start;
    let scroller: Element | null = null;
    let scrolledFrom = 0;
    let frame = 0;

    const follow = () => {
      const scrolled = scroller ? scroller.scrollTop - scrolledFrom : 0;
      this.moveTo({ x: pointer.x - start.x, y: pointer.y - start.y + scrolled });
    };
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (!scroller) return;
      const step = scrollStep(scroller, pointer.y);
      if (step === 0) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== before) follow();
    };
    const swallowClick = (click: Event) => click.stopPropagation();

    this.listen((on) => {
      on(document, 'pointermove', (move) => {
        const { clientX, clientY } = move as PointerEvent;
        pointer = { x: clientX, y: clientY };
        if (!this.drag()) {
          if (Math.hypot(clientX - start.x, clientY - start.y) <= ACTIVATION_DISTANCE) return;
          if (!this.pickUp(id)) return;
          scroller = scrollerOf(this.host);
          scrolledFrom = scroller?.scrollTop ?? 0;
          // The press ends as a click on whatever it is over; that is not a choice.
          document.addEventListener('click', swallowClick, true);
          window.getSelection()?.removeAllRanges();
          frame = requestAnimationFrame(scroll);
        }
        if (move.cancelable) move.preventDefault();
        follow();
      });
      on(document, 'selectionchange', () => {
        if (this.drag()) window.getSelection()?.removeAllRanges();
      });
      on(document, 'pointerup', () => (this.drag() ? this.drop() : this.release()));
      on(document, 'pointercancel', () => this.cancel());
      on(window, 'resize', () => this.cancel());
      on(document, 'visibilitychange', () => this.cancel());
      on(document, 'keydown', (key) => {
        if ((key as KeyboardEvent).code === 'Escape') this.cancel();
      });
      return () => {
        cancelAnimationFrame(frame);
        // The document is held, not looked up again: this runs after the click that ends the drag, which may be after the page is gone.
        const page = document;
        setTimeout(() => page.removeEventListener('click', swallowClick, true), 50);
      };
    });
  }

  /** A key on an item's handle: Space or Enter picks the item up. */
  key(event: KeyboardEvent, id: string): void {
    if (this.drag() || !HANDLE_START_KEYS.includes(event.code)) return;
    event.preventDefault();
    this.release();
    if (!this.pickUp(id)) return;
    this.listen((on) => {
      // From the next event on: this press must not also drop what it picked up.
      const timer = setTimeout(() => on(document, 'keydown', (key) => this.dragKey(key as KeyboardEvent)));
      on(window, 'resize', () => this.cancel());
      on(document, 'visibilitychange', () => this.cancel());
      return () => clearTimeout(timer);
    });
  }

  private dragKey(event: KeyboardEvent): void {
    if (DROP_KEYS.includes(event.code)) {
      event.preventDefault();
      this.drop();
      return;
    }
    if (event.code === 'Escape') {
      // The dialog or card around the list must not read it too.
      event.preventDefault();
      this.cancel();
      return;
    }
    if (event.code !== 'ArrowDown' && event.code !== 'ArrowUp') return;
    event.preventDefault();
    const drag = this.drag();
    const to = drag ? drag.over + (event.code === 'ArrowDown' ? 1 : -1) : -1;
    const rect = drag?.rects[to];
    if (!drag || !rect) return;
    const own = drag.rects[drag.from]!;
    // Past its own place the item lines up with the foot of the one it passes.
    this.moveTo({ x: 0, y: to > drag.from ? rect.bottom - own.bottom : rect.top - own.top });
    this.items()[to]?.element.scrollIntoView?.({ block: 'nearest' });
  }

  private pickUp(id: string): boolean {
    const from = this.items().findIndex((item) => item.id() === id);
    if (from < 0) return false;
    const rects = this.items().map((item) => item.element.getBoundingClientRect());
    this.drag.set({ id, from, over: from, rects, delta: { x: 0, y: 0 } });
    const picked = `Picked up draggable item ${id}.`;
    this.announcement.set(picked);
    // As `@dnd-kit` does, the next thing said is where it is: over its own place.
    setTimeout(() => {
      if (this.drag() && this.announcement() === picked) this.announceOver(id, id);
    });
    return true;
  }

  private moveTo(delta: Point): void {
    const drag = this.drag();
    if (!drag) return;
    const over = nearestIndex(drag.rects, drag.from, delta);
    this.drag.set({ ...drag, delta, over });
    if (over !== drag.over) {
      this.announceOver(drag.id, this.items()[over]?.id());
    }
  }

  private announceOver(id: string, over: string | undefined): void {
    this.announcement.set(`Draggable item ${id} was moved over droppable area ${over}.`);
  }

  private drop(): void {
    const drag = this.drag();
    this.release();
    if (!drag) return;
    const ids = this.items().map((item) => item.id());
    this.drag.set(null);
    this.announcement.set(`Draggable item ${drag.id} was dropped over droppable area ${ids[drag.over]}`);
    if (drag.over !== drag.from) this.reordered.emit(movedTo(ids, drag.from, drag.over));
  }

  private cancel(): void {
    const drag = this.drag();
    this.release();
    if (!drag) return;
    this.drag.set(null);
    this.announcement.set(`Dragging was cancelled. Draggable item ${drag.id} was dropped.`);
  }

  /** Add listeners through `add`, all of which `release` takes down. */
  private listen(add: (on: (target: EventTarget, type: string, listener: (event: Event) => void) => void) => () => void): void {
    const removals: (() => void)[] = [];
    const undo = add((target, type, listener) => {
      target.addEventListener(type, listener);
      removals.push(() => target.removeEventListener(type, listener));
    });
    this.release = () => {
      this.release = () => undefined;
      removals.forEach((remove) => remove());
      undo();
    };
  }
}

/**
 * One item of a `qt-sortable-list`, drawn where the drag puts it. It has no
 * role of its own: the handle is the control, so what else the item holds
 * (buttons, links) is never inside a button.
 */
@Directive({
  selector: '[qtSortableItem]',
  host: {
    '[style.transform]': 'transform()',
    '[style.transition]': 'transition()',
    '[style.opacity]': 'dragged() ? 0.5 : null',
    '[style.z-index]': 'dragged() ? 10 : null',
  },
})
export class SortableItem {
  readonly id = input.required<string>({ alias: 'qtSortableItem' });
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  protected readonly list = inject(SortableList);

  readonly dragged = computed(() => this.list.drag()?.id === this.id());

  /** The dragged item follows the pointer; the ones it passes make room for it. */
  protected readonly transform = computed(() => {
    const drag = this.list.drag();
    if (!drag) return null;
    if (drag.id === this.id()) return `translate3d(${Math.round(drag.delta.x)}px, ${Math.round(drag.delta.y)}px, 0)`;
    const index = this.list.indexOf(this);
    const own = drag.rects[drag.from]!;
    const gap = gapBetween(drag.rects, drag.from);
    if (index > drag.from && index <= drag.over) return `translate3d(0px, ${-(own.height + gap)}px, 0)`;
    if (index < drag.from && index >= drag.over) return `translate3d(0px, ${own.height + gap}px, 0)`;
    return null;
  });
  protected readonly transition = computed(() => (this.list.drag() && !this.dragged() ? 'transform 200ms ease' : null));
}

/** The control that drags its item, by pointer or keyboard: put it on a `<button>`. */
@Directive({
  selector: '[qtSortableHandle]',
  host: {
    'aria-roledescription': 'sortable',
    '[attr.aria-describedby]': 'list.instructionsId',
    '[attr.aria-pressed]': 'item.dragged() ? true : null',
    '(pointerdown)': 'list.press($event, item.id())',
    '(keydown)': 'list.key($event, item.id())',
  },
})
export class SortableHandle {
  protected readonly list = inject(SortableList);
  protected readonly item = inject(SortableItem);
}

/** The space between the dragged item and its neighbour. */
function gapBetween(rects: readonly DOMRect[], from: number): number {
  const [above, below] = from > 0 ? [rects[from - 1], rects[from]] : [rects[0], rects[1]];
  return above && below ? below.top - above.bottom : 0;
}

/** The nearest ancestor that scrolls up and down, else the page. */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return document.scrollingElement;
}

/** How far to scroll for a pointer at `y`: faster the nearer the edge, nothing in the middle. */
function scrollStep(scroller: Element, y: number): number {
  const page = scroller === document.scrollingElement;
  const { top, height } = page ? { top: 0, height: window.innerHeight } : scroller.getBoundingClientRect();
  const band = height * SCROLL_BAND;
  if (y <= top + band) return -SCROLL_SPEED * Math.min(1, (top + band - y) / band);
  if (y >= top + height - band) return SCROLL_SPEED * Math.min(1, (y - (top + height - band)) / band);
  return 0;
}
