import { effect } from '@angular/core';

import { isInFloatingLayer } from '@/lib/ui/floating-layer';

export interface ClickOutsideOptions {
  /** The element a press must miss to count as outside. */
  element: () => HTMLElement | null | undefined;
  /** Called with the event when a press lands outside the element and every excluded one. */
  onClickOutside: (event: MouseEvent) => void;
  /** Whether detection is active (read as a signal). Default true. */
  enabled?: () => boolean;
  /** Elements whose presses are not outside: a toggle that must not close its own menu. */
  exclude?: () => ReadonlyArray<HTMLElement | null | undefined>;
  /** Called on Escape; returning no function (read as a signal) adds no key listener. */
  onEscape?: () => ((event: KeyboardEvent) => void) | undefined;
  /**
   * Listen for Escape in the capture phase and swallow it after calling
   * `onEscape`: for a popover inside a modal, whose Escape must not also
   * dismiss the dialog. Default false.
   */
  escapeCapture?: boolean;
}

/**
 * Presses outside an element, and Escape: the port of `useClickOutside`
 * (`hooks/useClickOutside.ts`). Listens at the document only while enabled,
 * and never answers a press or Escape inside the topmost floating layer (the
 * always-on Console is not part of whatever is open beneath it).
 *
 * Call it in an injection context; the listeners go with the injector.
 */
export function clickOutside(options: ClickOutsideOptions): void {
  const { element, onClickOutside, escapeCapture = false } = options;

  effect((onCleanup) => {
    if (options.enabled && !options.enabled()) return;
    const onEscape = options.onEscape?.();

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (isInFloatingLayer(event.target)) return;
      if (element()?.contains(target)) return;
      for (const excluded of options.exclude?.() ?? []) {
        if (excluded?.contains(target)) return;
      }
      onClickOutside(event);
    };

    const handleKeyDown = onEscape
      ? (event: KeyboardEvent) => {
          if (event.key !== 'Escape') return;
          if (isInFloatingLayer(event.target)) return;
          if (escapeCapture) {
            event.stopPropagation();
            event.preventDefault();
          }
          onEscape(event);
        }
      : undefined;

    document.addEventListener('mousedown', handleClickOutside);
    if (handleKeyDown) document.addEventListener('keydown', handleKeyDown, escapeCapture);

    onCleanup(() => {
      document.removeEventListener('mousedown', handleClickOutside);
      if (handleKeyDown) document.removeEventListener('keydown', handleKeyDown, escapeCapture);
    });
  });
}
