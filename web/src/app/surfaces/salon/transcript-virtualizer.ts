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
  /**
   * While true, the scroller stays where it is when a row changes size. A chip
   * that is opened becomes a row of its own under another key, so it is measured
   * as if for the first time, and one that begins above the view would push what
   * was pressed out of sight by all that it grew.
   */
  holdStill: (still: boolean) => void;
  scrollToIndex: (index: number, options?: { align?: 'start' | 'center' | 'end' | 'auto' }) => void;
}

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
 */
export function rowVirtualizer(source: {
  scroller: () => HTMLElement | null;
  keys: () => readonly string[];
  rowElements: () => readonly HTMLElement[];
}): RowVirtualizer {
  const rows = signal<VirtualItem[]>([]);
  const totalSize = signal(0);
  const publish = () => {
    rows.set(virtualizer.getVirtualItems());
    totalSize.set(virtualizer.getTotalSize());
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
        const size = measureElement(element, entry, instance);
        if (size > 0 || !isHidden(instance.scrollElement)) return size;
        const index = instance.indexFromElement(element);
        return instance.itemSizeCache.get(instance.options.getItemKey(index)) ?? instance.options.estimateSize(index);
      },
      scrollToFn: elementScroll,
      onChange: () => publish(),
    };
  };
  const virtualizer = new Virtualizer<HTMLElement, HTMLElement>(options());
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
    holdStill: (still) => (virtualizer.shouldAdjustScrollPositionOnItemSizeChange = still ? () => false : undefined),
    scrollToIndex: (index, { align = 'auto' } = {}) => virtualizer.scrollToIndex(index, { align, behavior: 'auto' }),
  };
}
