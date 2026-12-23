import { DestroyRef, afterRenderEffect, inject, signal, untracked, type Signal } from '@angular/core';
import {
  Virtualizer,
  elementScroll,
  measureElement,
  observeElementOffset,
  observeElementRect,
  type VirtualItem,
  type VirtualizerOptions,
} from '@tanstack/virtual-core';

export interface RowVirtualizer {
  /** The rows to draw now. */
  readonly rows: Signal<VirtualItem[]>;
  readonly totalSize: Signal<number>;
  /** Where a row is, drawn or not. */
  rowOf: (key: string) => { start: number; size: number } | undefined;
  /** The rows between two heights, drawn or not, and a few before them. */
  rowsBetween: (from: number, to: number) => VirtualItem[];
  scrollToIndex: (index: number, options?: { align?: 'start' | 'center' | 'end' | 'auto' }) => void;
}

/** The style that puts a row in its place. */
export const rowTransform = (start: number) => `translateY(${start}px)`;

/** In a tab behind another nothing has a size, and every size and place reads as nought. */
const isHidden = (scroller: HTMLElement | null) => !scroller || scroller.clientHeight === 0;

/**
 * The transcript's virtual rows: TanStack Virtual's core with Angular's
 * signals around it, as `useVirtualizer` puts React's state around it. Rows
 * have no fixed height; each is measured as it is drawn and whenever it
 * changes size (a narrow chat stacks its rows with CSS alone). `rowElements` are
 * the drawn rows, each carrying `data-index`. Called in an injection context.
 *
 * While the chat's tab is hidden no row is drawn, as in React: a terminal
 * embedded in one would otherwise go on listening behind the terminal's own
 * tab, and close that tab the moment the shell ends. The rows keep the sizes
 * they had, and the scroller its place. (React measures each drawn row as
 * nothing on its way out, so the transcript is somewhere else when the tab
 * comes back.)
 *
 * It only says where the rows are. Where the view is, is `AutoScroll`'s alone,
 * so the library's own corrections of the scroll are off: they leave out a row
 * that runs past the top of the view, add to a scroll position the page has
 * already left, and are cut short by a list that has yet to grow. A row that
 * changes size on the page moves the others in the same frame, and `placed` is
 * called before that frame is drawn.
 */
export function rowVirtualizer(source: {
  scroller: () => HTMLElement | null;
  keys: () => readonly string[];
  rowElements: () => readonly HTMLElement[];
  /** The element as tall as all the rows. */
  sizer: () => HTMLElement;
  /** The rows have been moved on the page. */
  placed: () => void;
}): RowVirtualizer {
  const rows = signal<VirtualItem[]>([]);
  const totalSize = signal(0);
  const publish = () => {
    rows.set(virtualizer.getVirtualItems());
    totalSize.set(virtualizer.getTotalSize());
  };
  /** The change being told of was seen on the page, not made by drawing it. */
  let seenOnPage = false;
  /** Move what is drawn without waiting for the next drawing, which would come a frame late and show the rows over one another. */
  const moveRows = () => {
    for (const element of untracked(source.rowElements)) {
      const start = virtualizer.measurementsCache[Number(element.dataset['index'])]?.start;
      if (start !== undefined) element.style.transform = rowTransform(start);
    }
    untracked(source.sizer).style.height = `${virtualizer.getTotalSize()}px`;
    source.placed();
  };
  const options = (): VirtualizerOptions<HTMLElement, HTMLElement> => {
    const keys = untracked(source.keys);
    return {
      count: keys.length,
      getScrollElement: () => untracked(source.scroller),
      estimateSize: () => 150,
      overscan: 5,
      getItemKey: (index: number) => keys[index] ?? index,
      observeElementRect,
      observeElementOffset: (instance, report) =>
        observeElementOffset(instance, (offset, scrolling) => {
          if (!isHidden(instance.scrollElement)) report(offset, scrolling);
        }),
      measureElement: (element, entry, instance) => {
        seenOnPage ||= entry !== undefined;
        const size = measureElement(element, entry, instance);
        if (size > 0 || !isHidden(instance.scrollElement)) return size;
        const index = instance.indexFromElement(element);
        return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index);
      },
      scrollToFn: elementScroll,
      onChange: () => {
        publish();
        if (seenOnPage) moveRows();
        seenOnPage = false;
      },
    };
  };
  const virtualizer = new Virtualizer<HTMLElement, HTMLElement>(options());
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
  const unmount = virtualizer._didMount();
  inject(DestroyRef).onDestroy(unmount);

  afterRenderEffect(() => {
    source.scroller();
    source.keys();
    untracked(() => {
      virtualizer.setOptions(options());
      virtualizer._willUpdate();
      publish();
    });
  });
  afterRenderEffect(() => {
    const elements = source.rowElements();
    untracked(() => elements.forEach((element) => virtualizer.measureElement(element)));
  });

  return {
    rows: rows.asReadonly(),
    totalSize: totalSize.asReadonly(),
    rowOf: (key) => virtualizer.measurementsCache[untracked(source.keys).indexOf(key)],
    rowsBetween: (from, to) => {
      const found: VirtualItem[] = [];
      const first = virtualizer.getVirtualItemForOffset(Math.max(0, from));
      for (let index = Math.max(0, (first?.index ?? 0) - 3); index < virtualizer.measurementsCache.length; index++) {
        const row = virtualizer.measurementsCache[index]!;
        if (row.start >= to) break;
        found.push(row);
      }
      return found;
    },
    scrollToIndex: (index, { align = 'auto' } = {}) => virtualizer.scrollToIndex(index, { align, behavior: 'auto' }),
  };
}
