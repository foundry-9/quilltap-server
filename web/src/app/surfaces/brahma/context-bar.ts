import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { ContextChip, PendingContextItem } from '@/lib/ui/brahma-console/context-chips';

import { Icon, type IconName } from '../../ui/icon';
import { ConsoleContextDialog } from './context-dialog';

const KINDS: Record<ContextChip['ref']['kind'], { icon: IconName; name: string }> = {
  chat: { icon: 'chat', name: 'Conversation' },
  project: { icon: 'projects', name: 'Project' },
  store: { icon: 'scriptorium', name: 'Document store' },
  general: { icon: 'book', name: 'Quilltap General' },
};

/**
 * The sources of a Writing Assistant conversation: a chip for each, which may
 * be taken away, with the vaults of a conversation's cast beneath it; one that
 * is gone is struck through. The port of `ConsoleContextBar`
 * (`components/brahma-console/ConsoleContextBar.tsx`).
 */
@Component({
  selector: 'qt-console-context-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleContextDialog, Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-console-context-bar" aria-label="Sources for this piece" role="group">
      @if (chips().length === 0) {
        <p class="text-xs qt-text-secondary">
          No sources named. The engine shall write from its own resources — or add a conversation, project or store for it to consult.
        </p>
      } @else {
        <ul class="flex flex-wrap gap-1.5">
          @for (chip of chips(); track chip.key) {
            <li class="flex flex-col gap-1">
              <span
                class="qt-console-context-chip"
                [class.qt-console-context-chip-missing]="chip.missing"
                [attr.title]="chip.missing ? KINDS[chip.ref.kind].name + ' — no longer on the books' : KINDS[chip.ref.kind].name"
              >
                <qt-icon [name]="KINDS[chip.ref.kind].icon" class="w-3.5 h-3.5 shrink-0" />
                <span class="truncate">
                  @if (chip.missing) {
                    <s>{{ chip.label }}</s>
                  } @else {
                    {{ chip.label }}
                  }
                </span>
                <button
                  type="button"
                  class="qt-console-context-chip-remove"
                  [disabled]="disabled()"
                  [attr.aria-label]="'Remove ' + chip.label + ' from the context'"
                  (click)="removed.emit(chip)"
                >
                  <qt-icon name="close" class="w-3 h-3" />
                </button>
              </span>
              @if (chip.derived.length > 0) {
                <ul class="flex flex-wrap gap-1 pl-3" [attr.aria-label]="'Characters in ' + chip.label">
                  @for (vault of chip.derived; track vault.key) {
                    <li class="qt-console-context-chip qt-console-context-chip-derived">
                      <qt-icon name="characters" class="w-3 h-3 shrink-0" />
                      <span class="truncate">{{ vault.label }}</span>
                    </li>
                  }
                </ul>
              }
            </li>
          }
        </ul>
      }
      <div>
        <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="disabled()" (click)="adding.set(true)">
          <qt-icon name="plus" class="w-3.5 h-3.5" /> Add to context
        </button>
      </div>
    </div>
    @if (adding()) {
      <qt-console-context-dialog [existingKeys]="keys()" (closed)="adding.set(false)" (added)="add($event)" />
    }
  `,
})
export class ConsoleContextBar {
  readonly chips = input.required<readonly ContextChip[]>();
  /** Nothing may be changed now: a reply is arriving, or a change is being saved. */
  readonly disabled = input(false);
  readonly removed = output<ContextChip>();
  readonly added = output<PendingContextItem[]>();

  protected readonly KINDS = KINDS;
  protected readonly adding = signal(false);
  protected readonly keys = computed(() => new Set(this.chips().map((chip) => chip.key)));

  protected add(items: PendingContextItem[]): void {
    this.adding.set(false);
    this.added.emit(items);
  }
}
