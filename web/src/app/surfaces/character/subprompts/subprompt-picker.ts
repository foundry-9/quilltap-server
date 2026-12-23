import { ChangeDetectionStrategy, Component, computed, input, linkedSignal, output, signal } from '@angular/core';

import { subpromptIdKey, type SubpromptRecord } from '@/lib/ui/character/subprompts';
import { truncateText } from '@/lib/utils/truncate-text';

import { Icon } from '../../../ui/icon';
import { elementId } from '../element-id';
import { SubpromptEditorModal, type SubpromptSaved } from './subprompt-editor-modal';
import { injectCharacterSubprompts } from './subprompts-data';

/**
 * The "Subprompts" disclosure under a character's system-prompt choice (New
 * Chat, L2; the Salon's participants, L4): how many are in play, and once open
 * a checkbox for each in the character's vault and *New subprompt…*, whose
 * subprompt is ticked on as it is made. The port of `SubpromptPicker`
 * (`components/subprompts/SubpromptPicker.tsx`).
 *
 * The list opens in place rather than floating, so it works the same inside a
 * scrolling sidebar as in a dialog. The caller owns `selectedIds` and hears
 * the whole next set.
 *
 * @example
 * <qt-subprompt-picker [characterId]="id()" [selectedIds]="picked()" size="sm" (changed)="picked.set($event)" />
 */
@Component({
  selector: 'qt-subprompt-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SubpromptEditorModal],
  host: { class: 'block' },
  template: `
    <div class="subprompt-picker">
      <button
        type="button"
        [class]="small() ? smallClass : mediumClass"
        title="Subprompts in play for this chat"
        [disabled]="disabled()"
        [attr.aria-expanded]="open()"
        [attr.aria-controls]="listId"
        (click)="open.set(!open())"
      >
        <span class="truncate">
          <span [class]="small() ? '' : 'font-medium'">Subprompts</span><span class="qt-text-secondary"> · {{ summary() }}</span>
        </span>
        <qt-icon [name]="open() ? 'chevron-down' : 'chevron-right'" class="w-3.5 h-3.5 flex-shrink-0" />
      </button>

      @if (open()) {
        <div [id]="listId" class="mt-1 rounded-lg border qt-border-default qt-bg-card space-y-1" [class]="small() ? 'p-1.5' : 'p-2'">
          @if (list.subprompts().length === 0 && !list.isLoading()) {
            <p class="text-xs qt-text-secondary px-1 py-0.5">{{ characterName() ?? 'This character' }} has no subprompts yet.</p>
          }
          @for (one of list.subprompts(); track one.id) {
            <label class="flex items-start gap-2 px-1 py-0.5 rounded cursor-pointer" [class]="disabled() ? 'opacity-60 cursor-not-allowed' : ''" [title]="excerpt(one)">
              <input
                #box
                type="checkbox"
                class="qt-checkbox mt-0.5"
                [attr.aria-label]="'Subprompt ' + one.title"
                [checked]="isTicked(one.id)"
                [disabled]="disabled()"
                (change)="toggle(one.id, box.checked)"
              />
              <span class="text-sm qt-text min-w-0 truncate">{{ one.title }}</span>
            </label>
          }
          <!-- Ticked on, and no longer a file: still shown, so it can be unticked. -->
          @for (id of missing(); track id) {
            <label class="flex items-start gap-2 px-1 py-0.5 rounded cursor-pointer" title="This subprompt no longer exists in the vault">
              <input type="checkbox" class="qt-checkbox mt-0.5" checked [attr.aria-label]="'Missing subprompt ' + id" [disabled]="disabled()" (change)="toggle(id, false)" />
              <span class="text-sm qt-text-secondary line-through min-w-0 truncate">{{ id }}</span>
            </label>
          }
          <button
            type="button"
            class="qt-button-ghost qt-button-sm w-full flex items-center justify-start gap-1.5 mt-1"
            [disabled]="disabled()"
            (click)="adding.set(true)"
          >
            <qt-icon name="plus" class="w-3.5 h-3.5" />
            New subprompt…
          </button>
        </div>
      }

      @if (adding()) {
        <qt-subprompt-editor-modal [characterId]="characterId()" [characterName]="characterName()" (closed)="adding.set(false)" (saved)="onSaved($event)" />
      }
    </div>
  `,
})
export class SubpromptPicker {
  readonly characterId = input.required<string>();
  readonly characterName = input<string>();
  readonly selectedIds = input.required<readonly string[]>();
  readonly disabled = input(false);
  /** `sm` is the sidebar card's compact form. */
  readonly size = input<'sm' | 'md'>('md');
  /** Start open (the New Chat card, where there is room). */
  readonly defaultOpen = input(false);
  /** The whole next set of ids. */
  readonly changed = output<string[]>();

  protected readonly smallClass = 'qt-select qt-select-sm w-full flex items-center justify-between gap-2 text-left';
  protected readonly mediumClass =
    'w-full flex items-center justify-between gap-2 rounded-lg border qt-border-default qt-bg-default px-3 py-1.5 text-sm qt-text focus:outline-none focus:ring-2 qt-focus-ring text-left';
  protected readonly listId = elementId('subprompts');
  protected readonly small = computed(() => this.size() === 'sm');
  protected readonly open = linkedSignal(() => this.defaultOpen());
  protected readonly adding = signal(false);

  protected readonly list = injectCharacterSubprompts(this.characterId, () => ({
    enabled: this.open() || this.selectedIds().length > 0,
  }));
  // Ids are compared as the server matches them, whatever their case.
  private readonly selected = computed(() => new Set(this.selectedIds().map(subpromptIdKey)));
  protected readonly missing = computed(() => {
    if (this.list.isLoading()) return [];
    const known = new Set(this.list.subprompts().map((one) => subpromptIdKey(one.id)));
    return this.selectedIds().filter((id) => !known.has(subpromptIdKey(id)));
  });
  protected readonly summary = computed(() => {
    const subprompts = this.list.subprompts();
    if (subprompts.length === 0) return this.list.isLoading() ? 'Loading…' : 'None on file';
    return `${subprompts.filter((one) => this.isTicked(one.id)).length} of ${subprompts.length} in play`;
  });

  protected isTicked(id: string): boolean {
    return this.selected().has(subpromptIdKey(id));
  }

  protected excerpt(one: SubpromptRecord): string {
    return truncateText(one.content, 200, { ellipsis: '' });
  }

  protected toggle(id: string, on: boolean): void {
    if (on === this.isTicked(id)) return;
    const key = subpromptIdKey(id);
    this.changed.emit(on ? [...this.selectedIds(), id] : this.selectedIds().filter((one) => subpromptIdKey(one) !== key));
  }

  protected onSaved({ subprompt, mode }: SubpromptSaved): void {
    if (mode === 'created' && !this.isTicked(subprompt.id)) this.changed.emit([...this.selectedIds(), subprompt.id]);
  }
}
