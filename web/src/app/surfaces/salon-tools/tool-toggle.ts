import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { AvailableTool } from '@/lib/api/contract/responses/tools';
import { describeNoRoom, type CheckState } from '@/lib/ui/tool-settings';

import { Icon } from '../../ui/icon';

/** The box at the head of a group: all on, all off, or some (`TriStateCheckbox` in React). */
@Component({
  selector: 'qt-tool-group-box',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      role="checkbox"
      class="relative flex items-center justify-center w-5 h-5 rounded border qt-border-input transition-colors"
      [class]="blocked() ? 'opacity-50 cursor-not-allowed' : 'hover:qt-border-primary'"
      [disabled]="!!blocked()"
      [attr.title]="blocked()"
      [attr.aria-label]="label()"
      [attr.aria-checked]="state() === 'checked' ? 'true' : state() === 'indeterminate' ? 'mixed' : 'false'"
      (click)="toggled.emit()"
    >
      @if (state() === 'checked') {
        <qt-icon name="check" class="w-3.5 h-3.5 qt-text-brand" />
      }
      @if (state() === 'indeterminate') {
        <div class="w-2.5 h-0.5 qt-bg-primary rounded-full"></div>
      }
    </button>
  `,
})
export class ToolGroupBox {
  readonly state = input.required<CheckState>();
  readonly label = input.required<string>();
  /** Why it cannot be changed, when it cannot. */
  readonly blocked = input<string | null>(null);
  readonly toggled = output<void>();
}

/** One tool and its switch, with why it is out of reach or had no room on the last turn (`ToolToggle` in React). */
@Component({
  selector: 'qt-tool-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (unavailable()) {
      <div
        class="flex items-start gap-3 p-2 rounded opacity-50 cursor-not-allowed"
        [class.ml-4]="nested()"
        [attr.title]="tool().unavailableReason || 'This tool is not available in the current context'"
      >
        <input type="checkbox" class="qt-checkbox mt-0.5 cursor-not-allowed" [id]="id()" [attr.aria-labelledby]="id() + '-name'" [checked]="false" disabled />
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2">
            <span [id]="id() + '-name'" class="font-medium text-sm qt-text">{{ tool().name }}</span>
            <span class="text-xs qt-text-warning">(unavailable)</span>
          </div>
          <p class="text-xs qt-text-secondary mt-0.5 line-clamp-2">{{ tool().description }}</p>
          @if (tool().unavailableReason; as reason) {
            <p class="text-xs qt-text-warning mt-1 italic">{{ reason }}</p>
          }
        </div>
      </div>
    } @else {
      <label
        class="flex items-start gap-3 p-2 rounded transition-colors"
        [class]="blocked() ? 'opacity-50 cursor-not-allowed' : 'hover:qt-bg-muted/30 cursor-pointer'"
        [class.ml-4]="nested()"
        [attr.for]="id()"
        [attr.title]="blocked()"
      >
        <input
          type="checkbox"
          class="qt-checkbox mt-0.5"
          [class.cursor-not-allowed]="!!blocked()"
          [id]="id()"
          [checked]="enabled()"
          [disabled]="!!blocked()"
          [attr.aria-describedby]="blocked() ? id() + '-blocked' : noRoom() ? id() + '-no-room' : null"
          (change)="toggled.emit()"
        />
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2">
            <span class="font-medium text-sm qt-text">{{ tool().name }}</span>
            @if (noRoom()) {
              <span class="text-xs qt-text-warning">(no room)</span>
            }
          </div>
          <p class="text-xs qt-text-secondary mt-0.5 line-clamp-2">{{ tool().description }}</p>
          @if (noRoom(); as note) {
            <p [id]="id() + '-no-room'" class="text-xs qt-text-warning mt-1 italic">{{ note }}</p>
          }
          @if (blocked(); as hint) {
            <p [id]="id() + '-blocked'" class="sr-only">{{ hint }}</p>
          }
        </div>
      </label>
    }
  `,
})
export class ToolToggle {
  readonly tool = input.required<AvailableTool>();
  readonly enabled = input.required<boolean>();
  /** The group is off: why this switch cannot change anything. */
  readonly blocked = input<string | null>(null);
  readonly nested = input(false);
  /** The dialog is a chat's, so what the chat cannot use is greyed. */
  readonly showAvailability = input(true);
  readonly toggled = output<void>();

  protected readonly id = computed(() => `tool-toggle-${this.tool().id}`);
  protected readonly unavailable = computed(() => this.showAvailability() && this.tool().available === false);
  /** Switched on, but the last turn's model had no room for it (#777). */
  protected readonly noRoom = computed(() =>
    this.showAvailability() && this.enabled() && !this.blocked() ? describeNoRoom(this.tool()) : null,
  );
}
