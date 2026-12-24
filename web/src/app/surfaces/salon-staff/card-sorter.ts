import { Component, ChangeDetectionStrategy, DestroyRef, Directive, ElementRef, computed, contentChildren, inject, input, output, signal } from '@angular/core';

import { movedTo } from '../settings-providers/cards/sortable-list';

/** How far a mouse travels before a press is a drag, so that a click stays a click. */
const MOUSE_DISTANCE = 8;
/** How long a finger rests, and how far it may stray meanwhile, so that a swipe still scrolls. */
const TOUCH_DELAY_MS = 250;
const TOUCH_TOLERANCE = 5;
/** The band at the head and foot of the scrolling pane where a drag scrolls it, as a share of it. */
const SCROLL_BAND = 0.2;
const SCROLL_SPEED = 15;

interface Point {
  x: number;
  y: number;
}

interface Drag {
  id: string;
  from: number;
  over: number;
  /** Where the cards stood when it began. */
  rects: DOMRect[];
  delta: Point;
}

const centre = (rect: DOMRect): Point => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
const between = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The card a carried one would take the place of: the nearest by its middle, among those that can move. */
export function cardUnder(rects: readonly DOMRect[], movable: readonly boolean[], from: number, delta: Point): number {
  const own = centre(rects[from]!);
  const at = { x: own.x + delta.x, y: own.y + delta.y };
  let nearest = from;
  let least = Infinity;
  rects.forEach((rect, index) => {
    if (!movable[index]) return;
    const distance = between(centre(rect), at);
    if (distance < least) {
      least = distance;
      nearest = index;
    }
  });
  return nearest;
}

/** The next movable card from where the carried one is, the way an arrow points; null when there is none. */
export function cardTowards(rects: readonly DOMRect[], movable: readonly boolean[], at: number, key: string): number | null {
  const own = rects[at]!;
  const lies: Record<string, (rect: DOMRect) => boolean> = {
    ArrowDown: (rect) => rect.top > own.top,
    ArrowUp: (rect) => rect.top < own.top,
    ArrowRight: (rect) => rect.left >= own.right,
    ArrowLeft: (rect) => rect.right <= own.left,
  };
  const candidates = rects
    .map((rect, index) => ({ index, distance: between(centre(rect), centre(own)), fits: !!movable[index] && lies[key]!(rect) }))
    .filter((candidate) => candidate.fits)
    .sort((a, b) => a.distance - b.distance);
  return candidates[0]?.index ?? null;
}

let nextSorterId = 0;

/**
 * Cards in a grid, put in order by dragging one, or from the keyboard: Space or
 * Enter on a card's `[qtCardHandle]` picks it up, the arrows move it, Space, Enter or Tab puts it
 * down, Escape puts it back. It behaves, and speaks to a screen reader, as the
 * `@dnd-kit` grid of the old React board did. A card that cannot move makes
 * room and is never taken the place of.
 *
 * It keeps no order: it reports the new one, and the cards are drawn as the
 * caller hands them back.
 */
@Component({
  selector: 'qt-card-sorter',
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
export class CardSorter {
  readonly reordered = output<string[]>();

  readonly instructionsId = `qt-card-sorter-${++nextSorterId}`;
  readonly drag = signal<Drag | null>(null);
  protected readonly announcement = signal('');
  private readonly cards = contentChildren(SortableCard, { descendants: true });
  private release: () => void = () => undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.release());
  }

  indexOf(card: SortableCard): number {
    return this.cards().indexOf(card);
  }

  mouse(event: MouseEvent, id: string): void {
    if (event.button !== 0 || this.drag()) return;
    this.follow(event, id, 'mousemove', 'mouseup', (move) => move as MouseEvent, (travelled) => travelled > MOUSE_DISTANCE);
  }

  touch(event: TouchEvent, id: string): void {
    if (this.drag()) return;
    const [first] = event.touches;
    if (!first || event.touches.length > 1) return;
    let rested = false;
    const pickUp = this.follow(
      first,
      id,
      'touchmove',
      'touchend',
      (move) => (move as TouchEvent).touches[0] ?? first,
      () => rested,
      (travelled) => !rested && travelled > TOUCH_TOLERANCE,
    );
    const timer = setTimeout(() => {
      rested = true;
      pickUp();
    }, TOUCH_DELAY_MS);
    const release = this.release;
    this.release = () => {
      clearTimeout(timer);
      release();
    };
  }

  /** Follows a pointer until it is let go. Answers what picks the card up without waiting for it to move. */
  private follow(
    from: { clientX: number; clientY: number },
    id: string,
    moves: string,
    ends: string,
    pointOf: (event: Event) => { clientX: number; clientY: number },
    isDrag: (travelled: number) => boolean,
    isNot: (travelled: number) => boolean = () => false,
  ): () => void {
    this.release();
    const start: Point = { x: from.clientX, y: from.clientY };
    let pointer = start;
    let frame = 0;
    let scroller: HTMLElement | null = null;
    let scrolledFrom = 0;
    const move = () =>
      this.moveTo({ x: pointer.x - start.x, y: pointer.y - start.y + (scroller ? scroller.scrollTop - scrolledFrom : 0) });
    const scroll = () => {
      frame = requestAnimationFrame(scroll);
      if (!scroller) return;
      const { top, bottom, height } = scroller.getBoundingClientRect();
      const band = height * SCROLL_BAND;
      const step = pointer.y < top + band ? -SCROLL_SPEED : pointer.y > bottom - band ? SCROLL_SPEED : 0;
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      if (scroller.scrollTop !== before) move();
    };
    const swallowClick = (click: Event) => click.stopPropagation();
    const pickUp = () => {
      if (this.drag() || !this.pickUp(id)) return;
      scroller = scrollerOf(this.cards()[this.drag()!.from]!.element);
      scrolledFrom = scroller?.scrollTop ?? 0;
      // The press ends as a click on whatever it is over; that is no choice.
      document.addEventListener('click', swallowClick, true);
      window.getSelection()?.removeAllRanges();
      frame = requestAnimationFrame(scroll);
    };
    this.listen((on) => {
      on(document, moves, (event) => {
        const { clientX, clientY } = pointOf(event);
        pointer = { x: clientX, y: clientY };
        const travelled = Math.hypot(clientX - start.x, clientY - start.y);
        if (!this.drag()) {
          if (isNot(travelled)) {
            this.release();
            return;
          }
          if (!isDrag(travelled)) return;
          pickUp();
        }
        if (event.cancelable) event.preventDefault();
        move();
      });
      on(document, ends, () => (this.drag() ? this.drop() : this.release()));
      on(document, 'touchcancel', () => this.cancel());
      on(document, 'keydown', (event) => {
        if ((event as KeyboardEvent).code === 'Escape' && this.drag()) this.cancel();
      });
      on(document, 'visibilitychange', () => this.cancel());
      on(window, 'resize', () => this.cancel());
      return () => {
        cancelAnimationFrame(frame);
        const page = document;
        setTimeout(() => page.removeEventListener('click', swallowClick, true), 50);
      };
    });
    return pickUp;
  }

  /** Space or Enter on a card's handle. */
  key(event: KeyboardEvent, id: string): void {
    if (this.drag() || !['Space', 'Enter'].includes(event.code)) return;
    event.preventDefault();
    this.release();
    if (!this.pickUp(id)) return;
    this.listen((on) => {
      // From the next press on: this one must not also put it down.
      const timer = setTimeout(() => on(document, 'keydown', (press) => this.carry(press as KeyboardEvent)));
      on(document, 'visibilitychange', () => this.cancel());
      on(window, 'resize', () => this.cancel());
      return () => clearTimeout(timer);
    });
  }

  private carry(event: KeyboardEvent): void {
    if (['Space', 'Enter', 'Tab'].includes(event.code)) {
      event.preventDefault();
      this.drop();
    } else if (event.code === 'Escape') {
      event.preventDefault();
      this.cancel();
    } else if (event.code.startsWith('Arrow')) {
      event.preventDefault();
      const drag = this.drag()!;
      const to = cardTowards(drag.rects, this.movable(), drag.over, event.code);
      if (to === null) return;
      const own = centre(drag.rects[drag.from]!);
      const there = centre(drag.rects[to]!);
      this.moveTo({ x: there.x - own.x, y: there.y - own.y });
      this.cards()[to]?.element.scrollIntoView?.({ block: 'nearest' });
    }
  }

  private movable(): boolean[] {
    return this.cards().map((card) => card.movable());
  }

  private pickUp(id: string): boolean {
    const from = this.cards().findIndex((card) => card.id() === id);
    if (from < 0) return false;
    this.drag.set({ id, from, over: from, rects: this.cards().map((card) => card.element.getBoundingClientRect()), delta: { x: 0, y: 0 } });
    this.announcement.set(`Picked up draggable item ${id}.`);
    return true;
  }

  private moveTo(delta: Point): void {
    const drag = this.drag();
    if (!drag) return;
    const over = cardUnder(drag.rects, this.movable(), drag.from, delta);
    this.drag.set({ ...drag, delta, over });
    if (over !== drag.over) this.announcement.set(`Draggable item ${drag.id} was moved over droppable area ${this.cards()[over]?.id()}.`);
  }

  private drop(): void {
    const drag = this.drag();
    this.release();
    if (!drag) return;
    const ids = this.cards().map((card) => card.id());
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

  private listen(add: (on: (target: EventTarget, type: string, listener: (event: Event) => void) => void) => () => void): void {
    const removals: Array<() => void> = [];
    const undo = add((target, type, listener) => {
      target.addEventListener(type, listener, { passive: false });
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
 * One card of a `qt-card-sorter`. A pointer drags it by any part. It is no
 * button itself, since it holds controls; the keyboard has its `[qtCardHandle]`.
 */
@Directive({
  selector: '[qtSortableCard]',
  host: {
    '[style.transform]': 'transform()',
    '[style.transition]': 'transition()',
    '(mousedown)': 'movable() && sorter.mouse($event, id())',
    '(touchstart)': 'movable() && sorter.touch($event, id())',
  },
})
export class SortableCard {
  readonly id = input.required<string>({ alias: 'qtSortableCard' });
  readonly movable = input(true);
  readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  readonly sorter = inject(CardSorter);

  readonly carried = computed(() => this.sorter.drag()?.id === this.id());

  /** The carried card goes with the pointer; each other stands where the new order would put it. */
  protected readonly transform = computed(() => {
    const drag = this.sorter.drag();
    if (!drag) return null;
    if (drag.id === this.id()) return `translate3d(${Math.round(drag.delta.x)}px, ${Math.round(drag.delta.y)}px, 0)`;
    const index = this.sorter.indexOf(this);
    const order = movedTo(drag.rects.map((_, at) => String(at)), drag.over, drag.from);
    const own = drag.rects[index];
    const place = drag.rects[Number(order[index])];
    if (!own || !place || own === place) return null;
    return `translate3d(${place.left - own.left}px, ${place.top - own.top}px, 0)`;
  });
  protected readonly transition = computed(() => (this.sorter.drag() && !this.carried() ? 'transform 200ms ease' : null));
}

/** The button inside a movable card that picks it up from the keyboard. The caller names it. */
@Directive({
  selector: 'button[qtCardHandle]',
  host: {
    'aria-roledescription': 'draggable bid',
    '[attr.aria-describedby]': 'card.sorter.instructionsId',
    '[attr.aria-pressed]': 'card.carried() ? true : null',
    '(keydown)': 'card.sorter.key($event, card.id())',
  },
})
export class CardHandle {
  protected readonly card = inject(SortableCard);
}

/** The nearest pane round `element` that scrolls up and down. */
function scrollerOf(element: Element): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}
