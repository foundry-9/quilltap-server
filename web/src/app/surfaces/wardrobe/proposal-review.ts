import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { WARDROBE_SLOT_TYPES, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import { clientUuid } from '@/lib/utils/client-uuid';
import { summarizeReview, type OutfitDraft, type ReusedPiece, type ReviewItem } from '@/lib/ui/wardrobe/proposal-review';
import { WARDROBE_IMAGE_PROMPT_MAX_LENGTH } from '@/lib/wardrobe/image-prompt-limit';

const NOTHING_REUSED: readonly ReusedPiece[] = [];

/**
 * The review pane both wardrobe wizards show before anything is made: an
 * editable card for each proposed piece, and one that offers to bundle the
 * chosen pieces into an outfit. The port of `ProposalReview`
 * (`components/wardrobe/proposal-review/ProposalReview.tsx`). It holds
 * nothing: the wizard owns the proposal and is handed each change.
 */
@Component({
  selector: 'qt-proposal-review',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // A block that spaces its two parts as React's fragment is spaced by the dialog.
  host: { class: 'block space-y-4' },
  template: `
    @let look = outfit();
    <div class="space-y-4">
      @for (item of items(); track $index; let index = $index) {
        <div
          class="border qt-border-default rounded-lg p-4 space-y-3 transition-opacity"
          [class.opacity-50]="!item.selected"
        >
          <div class="flex items-start gap-3">
            <input
              type="checkbox"
              [checked]="item.selected"
              (change)="edit(index, { selected: $any($event.target).checked })"
              [attr.aria-label]="'Import ' + (item.title || 'this item')"
              class="qt-checkbox mt-1"
            />
            <div class="flex-1 min-w-0">
              <input
                type="text"
                [value]="item.title"
                (input)="edit(index, { title: $any($event.target).value })"
                aria-label="Item title"
                class="qt-input text-sm font-medium w-full"
                placeholder="Item title"
              />
            </div>
          </div>

          @if (item.selected) {
            <div class="ml-8">
              <span class="qt-label text-xs mb-1 block">Type(s)</span>
              <div class="flex flex-wrap gap-2">
                @for (type of slotTypes; track type) {
                  <label class="inline-flex items-center gap-1.5 cursor-pointer">
                    <input type="checkbox" [checked]="item.types.includes(type)" (change)="toggleType(index, type, $event)" class="qt-checkbox" />
                    <span class="text-xs capitalize qt-text">{{ type }}</span>
                  </label>
                }
              </div>
            </div>

            <div class="ml-8">
              <label [attr.for]="id + '-appropriateness-' + index" class="qt-label text-xs mb-1 block">Appropriateness</label>
              <input
                [id]="id + '-appropriateness-' + index"
                type="text"
                [value]="item.appropriateness"
                (input)="edit(index, { appropriateness: $any($event.target).value })"
                class="qt-input text-sm w-full"
                placeholder="e.g., formal, casual, intimate"
                maxlength="200"
              />
            </div>

            <div class="ml-8">
              <div class="flex items-center justify-between mb-1">
                <label [attr.for]="id + '-image-prompt-' + index" class="qt-label text-xs block">Portrait Cue</label>
                <span class="text-xs qt-text-secondary">{{ item.imagePrompt.length }}/{{ cueLimit }}</span>
              </div>
              <input
                [id]="id + '-image-prompt-' + index"
                type="text"
                [value]="item.imagePrompt"
                (input)="edit(index, { imagePrompt: $any($event.target).value })"
                class="qt-input text-sm w-full"
                placeholder="e.g., worn brown leather duster with brass buttons"
                [attr.maxlength]="cueLimit"
              />
            </div>

            <div class="ml-8">
              <label [attr.for]="id + '-description-' + index" class="qt-label text-xs mb-1 block">Description</label>
              <textarea
                [id]="id + '-description-' + index"
                [value]="item.description"
                (input)="edit(index, { description: $any($event.target).value })"
                rows="3"
                class="qt-textarea text-sm w-full"
                placeholder="Item description..."
              ></textarea>
            </div>
          }
        </div>
      }
    </div>

    <div
      class="border qt-border-default rounded-lg p-4 space-y-3 transition-opacity"
      [class.opacity-50]="!summary().willCreateOutfit"
    >
      <label class="flex items-start gap-3 cursor-pointer">
        <input
          type="checkbox"
          [checked]="summary().willCreateOutfit"
          [disabled]="!summary().outfitAvailable"
          (change)="editOutfit({ enabled: $any($event.target).checked })"
          class="qt-checkbox mt-1"
        />
        <span class="flex-1 min-w-0">
          <span class="text-sm font-medium qt-text block">Also create an outfit from these pieces</span>
          <span class="text-xs qt-text-secondary block mt-0.5">{{
            summary().outfitAvailable
              ? 'Bundles the ' + bundleCount() + ' selected items into a single outfit you can wear in one gesture.'
              : 'Select at least two items to bundle them into an outfit.'
          }}</span>
        </span>
      </label>

      @if (summary().willCreateOutfit) {
        <div class="ml-8">
          <label [attr.for]="id + '-outfit-title'" class="qt-label text-xs mb-1 block">Outfit title</label>
          <input
            [id]="id + '-outfit-title'"
            type="text"
            [value]="look.title"
            (input)="editOutfit({ title: $any($event.target).value })"
            class="qt-input text-sm font-medium w-full"
            placeholder="e.g., Midnight Gala Ensemble"
          />
        </div>

        <div class="ml-8">
          <label [attr.for]="id + '-outfit-appropriateness'" class="qt-label text-xs mb-1 block">Appropriateness</label>
          <input
            [id]="id + '-outfit-appropriateness'"
            type="text"
            [value]="look.appropriateness"
            (input)="editOutfit({ appropriateness: $any($event.target).value })"
            class="qt-input text-sm w-full"
            placeholder="e.g., formal, evening"
            maxlength="200"
          />
        </div>

        <div class="ml-8">
          <label [attr.for]="id + '-outfit-description'" class="qt-label text-xs mb-1 block">Description</label>
          <textarea
            [id]="id + '-outfit-description'"
            [value]="look.description"
            (input)="editOutfit({ description: $any($event.target).value })"
            rows="2"
            class="qt-textarea text-sm w-full"
            placeholder="The overall look..."
          ></textarea>
        </div>

        @if (reused().length > 0) {
          <fieldset class="ml-8">
            <legend class="qt-label text-xs mb-1 block">Also include from this rail</legend>
            <div class="space-y-1">
              @for (piece of reused(); track piece.id) {
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    [checked]="piece.selected"
                    (change)="keepReused(piece.id, $any($event.target).checked)"
                    class="qt-checkbox"
                  />
                  <span class="text-sm qt-text">{{ piece.title }}</span>
                </label>
              }
            </div>
            <p class="text-xs qt-text-secondary mt-1">
              Already hanging here; the outfit borrows them rather than stitching duplicates.
            </p>
          </fieldset>
        }

        <label class="ml-8 flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            [checked]="look.replace"
            (change)="editOutfit({ replace: $any($event.target).checked })"
            class="qt-checkbox mt-0.5"
          />
          <span class="text-sm qt-text">
            Replace everything in its slots when worn
            <span class="block text-xs qt-text-secondary">Off layers the pieces over whatever is already on.</span>
          </span>
        </label>
      }
    </div>
  `,
})
export class ProposalReview {
  readonly items = input.required<readonly ReviewItem[]>();
  readonly outfit = input.required<OutfitDraft>();
  /** Existing pieces offered for the outfit; none hides the list. */
  readonly reused = input<readonly ReusedPiece[]>(NOTHING_REUSED);

  readonly itemsChanged = output<ReviewItem[]>();
  readonly outfitChanged = output<OutfitDraft>();
  readonly reusedChanged = output<ReusedPiece[]>();

  protected readonly id = clientUuid();
  protected readonly slotTypes = WARDROBE_SLOT_TYPES;
  protected readonly cueLimit = WARDROBE_IMAGE_PROMPT_MAX_LENGTH;
  protected readonly summary = computed(() => summarizeReview(this.items(), this.outfit(), this.reused()));
  protected readonly bundleCount = computed(() => this.summary().selectedCount + this.summary().reusedCount);

  protected edit(index: number, changes: Partial<ReviewItem>): void {
    this.itemsChanged.emit(this.items().map((item, at) => (at === index ? { ...item, ...changes } : item)));
  }

  protected toggleType(index: number, type: WardrobeItemType, event: Event): void {
    const { types } = this.items()[index];
    const next = types.includes(type) ? types.filter((other) => other !== type) : [...types, type];
    // A piece keeps at least one slot: the last tick cannot be taken away.
    if (next.length === 0) (event.target as HTMLInputElement).checked = true;
    else this.edit(index, { types: next });
  }

  protected editOutfit(changes: Partial<OutfitDraft>): void {
    this.outfitChanged.emit({ ...this.outfit(), ...changes });
  }

  protected keepReused(id: string, selected: boolean): void {
    this.reusedChanged.emit(this.reused().map((piece) => (piece.id === id ? { ...piece, selected } : piece)));
  }
}
