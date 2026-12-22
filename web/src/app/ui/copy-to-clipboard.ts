import { signal, type Signal } from '@angular/core';

// The copy itself (the Clipboard API, then a hidden textarea) lives in
// `lib/ui/copy-text.ts`, shared with the React UI.
import { copyText } from '@/lib/ui/copy-text';

/** What `copyToClipboard` returns. */
export interface CopyToClipboard {
  /** True for a moment after a copy that worked. */
  readonly copied: Signal<boolean>;
  /** Copies `text`; answers whether it was copied. */
  copy: (text: string) => Promise<boolean>;
}

/**
 * The "click, then copied!" state machine: the port of `useCopyToClipboard`
 * (`hooks/useCopyToClipboard.ts`). `copy` writes the text to the clipboard
 * (the Clipboard API, else a hidden textarea and `document.execCommand`) and
 * turns `copied` true for `revertAfterMs`, so the caller can swap an icon or a
 * label.
 *
 * @example
 * protected readonly clipboard = copyToClipboard();
 * // template:
 * // <button type="button" (click)="clipboard.copy(someText())">
 * //   {{ clipboard.copied() ? 'Copied' : 'Copy' }}
 * // </button>
 */
export function copyToClipboard(revertAfterMs: number = 2000): CopyToClipboard {
  const copied = signal(false);

  const copy = async (text: string): Promise<boolean> => {
    if (!(await copyText(text))) return false;
    copied.set(true);
    window.setTimeout(() => copied.set(false), revertAfterMs);
    return true;
  };

  return { copied: copied.asReadonly(), copy };
}
