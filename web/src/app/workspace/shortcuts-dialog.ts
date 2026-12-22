import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';

import {
  OLDER_SHORTCUTS_HEADING,
  OLDER_SHORTCUTS_NOTE,
  SHORTCUTS,
  SHORTCUT_SCOPES,
  type ShortcutDef,
} from '@/lib/keyboard/shortcuts';

import { Modal } from '../ui/modal';
import { chordKeys, shortcut } from './shortcut';

const ALL: readonly ShortcutDef[] = SHORTCUTS;

/** One list of shortcuts with their keys, written for this computer. */
@Component({
  selector: 'qt-shortcut-rows',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ul class="space-y-1">
      @for (def of defs(); track def.id) {
        <li class="flex justify-between gap-4 qt-text-small">
          <span>{{ def.label }}</span>
          <span>
            @for (chord of chordsOf(def); track chord; let i = $index) {
              <span>
                @if (i > 0) {
                  <span class="qt-text-xs"> or </span>
                }
                <kbd class="px-1.5 py-0.5 qt-bg-accent qt-text-on-accent rounded">{{ keys(chord) }}</kbd>
              </span>
            }
          </span>
        </li>
      }
    </ul>
  `,
})
export class ShortcutRows {
  readonly defs = input.required<readonly ShortcutDef[]>();
  /** Show the older, desktop-only keys in place of the current ones. */
  readonly older = input(false);
  protected readonly keys = chordKeys;

  protected chordsOf(def: ShortcutDef): readonly string[] {
    return this.older() ? (def.desktopOnlyChords ?? []) : def.chords;
  }
}

/**
 * The keyboard shortcuts list, opened by `?` (`shortcuts.show`): the port of
 * `ShortcutsDialog` (`components/keyboard/ShortcutsDialog.tsx`).
 *
 * It draws the registry (`lib/keyboard/shortcuts.ts`) with `formatChord` for
 * this computer's platform: the same list `help/keyboard-shortcuts.md` is
 * generated from, so the two never disagree.
 */
@Component({
  selector: 'qt-shortcuts-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ShortcutRows],
  template: `
    <qt-modal
      [open]="open()"
      (closed)="closed.emit()"
      title="Keyboard Shortcuts"
      subtitle="The house's secret handshakes, for the operator in a hurry."
      maxWidth="2xl"
      [dirty]="false"
      [showCloseButton]="true"
    >
      <!-- Focusable, so the keyboard can scroll the list: nothing inside it takes focus (WCAG 2.1.1). -->
      <div class="space-y-4" tabindex="0" role="group" aria-label="Keyboard Shortcuts">
        @for (section of sections; track section.scope) {
          <section [attr.aria-labelledby]="'shortcuts-heading-' + section.scope">
            <h3 [id]="'shortcuts-heading-' + section.scope" class="qt-heading-4">{{ section.heading }}</h3>
            <p class="qt-text-xs mb-1">{{ section.where }}</p>
            <qt-shortcut-rows [defs]="section.defs" />
          </section>
        }
        @if (older.length > 0) {
          <section aria-labelledby="shortcuts-heading-older">
            <h3 id="shortcuts-heading-older" class="qt-heading-4">{{ olderHeading }}</h3>
            <p class="qt-text-xs mb-1">{{ olderNote }}</p>
            <qt-shortcut-rows [defs]="older" [older]="true" />
          </section>
        }
      </div>
    </qt-modal>
  `,
})
export class ShortcutsDialog {
  readonly open = input.required<boolean>();
  readonly closed = output<void>();

  protected readonly sections = SHORTCUT_SCOPES.map(({ scope, heading, where }) => ({
    scope,
    heading,
    where,
    defs: ALL.filter((def) => def.scope === scope),
  })).filter((section) => section.defs.length > 0);
  protected readonly older = ALL.filter((def) => def.desktopOnlyChords && def.desktopOnlyChords.length > 0);
  protected readonly olderHeading = OLDER_SHORTCUTS_HEADING;
  protected readonly olderNote = OLDER_SHORTCUTS_NOTE;
}

/** Mounted once by the workspace shell: `?` outside a text field opens the list. */
@Component({
  selector: 'qt-shortcuts-dialog-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShortcutsDialog],
  template: `<qt-shortcuts-dialog [open]="open()" (closed)="open.set(false)" />`,
})
export class ShortcutsDialogHost {
  protected readonly open = signal(false);

  constructor() {
    shortcut('shortcuts.show', () => {
      this.open.set(true);
    });
  }
}
