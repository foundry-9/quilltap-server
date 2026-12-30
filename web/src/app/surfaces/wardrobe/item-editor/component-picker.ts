import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { starredFirst } from '@/lib/mount-index/item-rules';
import { formatSlotLabels, isComposite, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import {
  GROUP_LABEL,
  GROUP_ORDER,
  getCandidateGroup,
  type CandidateGroup,
  type CandidateItem,
} from '@/lib/ui/wardrobe/component-candidates';
import { wardrobeOriginLabel } from '@/lib/wardrobe/wardrobe-container';

import { SlotBadge, SlotCheckboxGroup } from '../slot-ui';
import { StarMark } from '../../item-browser/star-mark';

/**
 * The outfit half of the item editor: the slots its components cover, what is
 * in it now, the searchable list of what may be bundled (grouped by slot), and
 * whether it clears its slots when worn. The editor owns the draft; this keeps
 * only which groups are folded.
 */
@Component({
  selector: 'qt-wardrobe-component-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SlotBadge, SlotCheckboxGroup, StarMark],
  host: { class: 'block' },
  template: `
    <div class="flex items-center justify-between mb-1 gap-2">
      <span class="qt-label">Components <span class="qt-text-xs qt-text-secondary">(auto types)</span></span>
      <div class="flex items-center gap-1 flex-wrap">
        @for (slot of effectiveTypes(); track slot) {
          <qt-slot-badge [slot]="slot" />
        } @empty {
          <span class="qt-text-xs qt-text-secondary italic">no slots covered yet</span>
        }
      </div>
    </div>
    <p class="qt-text-xs qt-text-small mb-2">Pick the items this outfit bundles together.</p>

    @if (chips().length > 0) {
      <div class="mb-2">
        <p class="qt-text-xs qt-text-secondary mb-1">Currently in this outfit:</p>
        <div class="flex flex-wrap gap-2">
          @for (chip of chips(); track chip.item.id) {
            <span class="inline-flex items-center gap-1 rounded-full qt-bg-muted border qt-border-default px-2 py-0.5 qt-text-xs">
              {{ chip.item.title }}
              @if (chip.origin) {
                <span class="qt-badge qt-badge-wardrobe-shared ml-1">{{ chip.origin }}</span>
              }
              <button
                type="button"
                [attr.aria-label]="'Remove ' + chip.item.title"
                (click)="componentToggled.emit(chip.item.id)"
                class="qt-text-secondary hover:qt-text"
              >×</button>
            </span>
          }
        </div>
      </div>
    }

    <input
      type="search"
      aria-label="Search items to add as components"
      [value]="search()"
      (input)="searchChanged.emit($any($event.target).value)"
      (blur)="blurred.emit()"
      placeholder="Search items to add as components…"
      class="qt-input mb-2"
    />

    <div class="max-h-64 overflow-y-auto rounded border qt-border-default qt-bg-muted/40">
      @if (loading()) {
        <div class="px-3 py-2 qt-text-small qt-text-secondary">Loading…</div>
      } @else if (eligible().length === 0) {
        <div class="px-3 py-2 qt-text-small qt-text-secondary">{{
          anyCandidates() ? 'No candidates match your filter.' : 'No other wardrobe items to bundle.'
        }}</div>
      } @else {
        @for (group of groups(); track group.key) {
          <div>
            <button
              type="button"
              (click)="toggleGroup(group.key)"
              class="w-full flex items-center justify-between px-3 py-1.5 qt-bg-muted/60 hover:qt-bg-muted text-sm font-medium qt-text-primary"
            >
              <span class="flex items-center gap-2">
                <span aria-hidden="true">{{ group.expanded ? '▼' : '▶' }}</span>
                <span>{{ group.label }}</span>
                <span class="qt-text-xs qt-text-secondary">({{ group.rows.length }})</span>
              </span>
            </button>
            @if (group.expanded) {
              <ul class="divide-y qt-border-default">
                @for (row of group.rows; track row.item.id) {
                  <li>
                    <label class="flex items-start gap-2 px-3 py-2 cursor-pointer hover:qt-bg-muted">
                      <input
                        type="checkbox"
                        class="qt-checkbox mt-0.5"
                        [checked]="row.checked"
                        (change)="componentToggled.emit(row.item.id)"
                      />
                      <qt-star-mark [starred]="row.item.starred" />
                      <span class="min-w-0 flex-1 break-words text-sm qt-text">{{ row.item.title }}</span>
                      @if (row.origin) {
                        <span class="qt-badge qt-badge-wardrobe-shared shrink-0">{{ row.origin }}</span>
                      }
                      <span class="shrink-0 max-w-[45%] text-right qt-text-xs qt-text-secondary">{{ row.detail }}</span>
                    </label>
                  </li>
                }
              </ul>
            }
          </div>
        }
      }
    </div>
    @if (showError()) {
      <p class="mt-1 text-xs qt-text-destructive">Add at least one component</p>
    }

    <div class="mt-3 border-t qt-border-default pt-3">
      <label
        class="inline-flex items-start gap-2 cursor-pointer"
        title="Check this if the outfit should replace everything in its designated slots."
      >
        <input
          type="checkbox"
          class="qt-checkbox mt-0.5"
          [checked]="replace()"
          (change)="replaceChanged.emit($any($event.target).checked)"
        />
        <span class="text-sm qt-text">
          Replace everything in its designated slots
          <span class="block qt-text-xs qt-text-muted">Off by default this outfit layers onto whatever's already worn. Check it to clear its designated slots first.</span>
        </span>
      </label>

      <!-- The components' slots are always in; more may be designated, and a
           replace outfit clears them all. -->
      <div class="mt-2">
        <p class="qt-text-xs qt-text-secondary mb-1">{{
          replace()
            ? 'Slots this outfit clears (its components’ slots are always included):'
            : 'Slots this outfit covers (its components’ slots are always included):'
        }}</p>
        <qt-slot-checkbox-group
          [value]="effectiveTypes()"
          [locked]="computedTypes()"
          lockedTitle="Covered by a component — always included"
          (toggled)="typeToggled.emit($event)"
        />
      </div>
    </div>
  `,
})
export class WardrobeComponentPicker {
  /** Every slot the outfit covers: its components', and those designated beyond them. */
  readonly effectiveTypes = input.required<readonly WardrobeItemType[]>();
  /** The slots its components cover: locked on. */
  readonly computedTypes = input.required<readonly WardrobeItemType[]>();
  readonly selected = input.required<readonly CandidateItem[]>();
  readonly search = input.required<string>();
  readonly loading = input.required<boolean>();
  /** There is something to bundle, whatever the search says. */
  readonly anyCandidates = input.required<boolean>();
  readonly eligible = input.required<readonly CandidateItem[]>();
  readonly replace = input.required<boolean>();
  readonly showError = input(false);

  readonly searchChanged = output<string>();
  readonly blurred = output<void>();
  readonly componentToggled = output<string>();
  readonly typeToggled = output<WardrobeItemType>();
  readonly replaceChanged = output<boolean>();

  private readonly folded = signal<ReadonlySet<CandidateGroup>>(new Set());

  protected readonly chips = computed(() =>
    this.selected().map((item) => ({ item, origin: wardrobeOriginLabel(item.origin) })),
  );
  protected readonly groups = computed(() => {
    const chosen = new Set(this.selected().map((item) => item.id));
    return GROUP_ORDER.map((key) => ({
      key,
      label: GROUP_LABEL[key],
      expanded: !this.folded().has(key),
      rows: starredFirst(this.eligible())
        .filter((item) => getCandidateGroup(item) === key)
        .map((item) => ({
          item,
          checked: chosen.has(item.id),
          origin: wardrobeOriginLabel(item.origin),
          detail: `${formatSlotLabels(item.types)}${isComposite(item) ? ' · bundle' : ''}${item.archived ? ' · archived' : ''}`,
        })),
    })).filter((group) => group.rows.length > 0);
  });

  protected toggleGroup(key: CandidateGroup): void {
    this.folded.update((folded) => {
      const next = new Set(folded);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }
}
