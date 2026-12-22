import { DestroyRef, Directive, effect, inject, input, output } from '@angular/core';

import { formatChord } from '@/lib/keyboard/chords';
import { isMacKeyboard } from '@/lib/keyboard/platform';
import {
  listenForShortcut,
  type ShortcutHandler,
  type ShortcutOptions,
} from '@/lib/keyboard/shortcut-listener';
import { shortcutLabel, type ShortcutId } from '@/lib/keyboard/shortcuts';
import type { ChordMatch } from '@/lib/keyboard/chords';

export type { ShortcutHandler, ShortcutOptions } from '@/lib/keyboard/shortcut-listener';

/**
 * Answer a document-level keyboard shortcut from the registry
 * (`lib/keyboard/shortcuts.ts`): the port of `useShortcut`
 * (`lib/keyboard/use-shortcut.ts`). The listener is `listenForShortcut`,
 * shared with React, so the rules are the same: `enabled` is asked at key
 * time, a key typed into a field is skipped unless the entry is `inFields`, a
 * key from inside a dialog is the dialog's, and `preventDefault` is called
 * unless the handler returns `false`.
 *
 * Call it in an injection context; the listener goes with the injector. A key
 * an element handles itself (the tab strip) calls `matchShortcut(event, id)`
 * in its own handler instead.
 */
export function shortcut(id: ShortcutId, handler: ShortcutHandler, options: ShortcutOptions = {}): void {
  const stop = listenForShortcut(id, () => ({ handler, options }));
  inject(DestroyRef).onDestroy(stop);
}

/** What `(qtShortcutPressed)` carries. */
export interface ShortcutPress {
  event: KeyboardEvent;
  match: Exclude<ChordMatch, false>;
}

/**
 * The same, from a template: `<section qtShortcut="settings.focus-search"
 * [qtShortcutEnabled]="visible()" (qtShortcutPressed)="focusSearch()">`. The
 * shortcut answers while the element exists; the key is always taken
 * (`preventDefault`). A handler that may decline uses {@link shortcut}.
 */
@Directive({ selector: '[qtShortcut]' })
export class Shortcut {
  readonly id = input.required<ShortcutId>({ alias: 'qtShortcut' });
  /** Whether the shortcut answers now. Default true. */
  readonly enabled = input(true, { alias: 'qtShortcutEnabled' });
  readonly pressed = output<ShortcutPress>({ alias: 'qtShortcutPressed' });

  constructor() {
    effect((onCleanup) => {
      const id = this.id();
      onCleanup(
        listenForShortcut(id, () => ({
          handler: (event, match) => this.pressed.emit({ event, match }),
          options: { enabled: () => this.enabled() },
        })),
      );
    });
  }
}

/** Whether this computer's Primary key is Command: for showing a key to a person. */
export function injectMacKeyboard(): boolean {
  return isMacKeyboard();
}

/** A shortcut's first chord, written for this computer ("⌘K", "Ctrl+K"). */
export function shortcutKeys(id: ShortcutId): string {
  return shortcutLabel(id, isMacKeyboard());
}

/** A chord written for this computer. */
export function chordKeys(chord: string): string {
  return formatChord(chord, isMacKeyboard());
}
