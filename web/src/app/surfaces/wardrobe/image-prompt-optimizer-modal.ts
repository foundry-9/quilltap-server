import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import {
  KIND_LABEL,
  describeScope,
  type DraftRecommendation,
  type OptimizeResponse,
} from '@/lib/ui/wardrobe/prompt-optimizer';
import { clientUuid } from '@/lib/utils/client-uuid';
import { WARDROBE_IMAGE_PROMPT_MAX_LENGTH } from '@/lib/wardrobe/image-prompt-limit';
import { wardrobeCollectionActionUrl, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';

type Stage = 'intro' | 'reviewing' | 'decide' | 'choose';

/**
 * The wardrobe's portrait-cue wizard: the port of `ImagePromptOptimizerModal`
 * (`components/wardrobe/image-prompt-optimizer-modal.tsx`).
 *
 * It says what will be reviewed (the browsed wardrobe's own garments), has
 * the cheap model check each cue against its description, and shows what it
 * recommends, each to be edited: make them all, or choose. Nothing is written
 * until then, and all at once.
 */
@Component({
  selector: 'qt-image-prompt-optimizer-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Polish the Portrait Cues"
      [showCloseButton]="true"
      [busy]="busy()"
      [dirty]="false"
      maxWidth="wide"
      dialogClass="overflow-hidden"
      bodyClass="qt-dialog-body-default space-y-4 flex-1 min-h-0 overflow-y-auto"
      footerClass="qt-dialog-footer-default flex-shrink-0"
      (closed)="closed.emit()"
    >
      @if (error()) {
        <div class="qt-alert-error rounded px-3 py-2 text-sm">{{ error() }}</div>
      }

      @if (stage() === 'intro' || stage() === 'reviewing') {
        <div class="space-y-3 text-sm qt-text">
          <p>
            A brisk clerk of modest wages will go through {{ scope().whose }} wardrobe, garment by garment, and compare each portrait cue — the short phrase whispered to the portraitist and the Lantern — with the piece's description. Blank cues are filled in, contradictory ones set right, and every one kept to {{ cueLimit }} characters.
          </p>
          <p class="qt-text-secondary text-xs">
            {{ scope().excluded }}, nothing archived, and no multi-part outfits (an outfit is drawn from its pieces). Garments covering several slots are included. Nothing is changed until you say so.
          </p>
          @if (stage() === 'reviewing') {
            <div class="flex items-center gap-3 px-3 py-2 rounded qt-bg-muted" role="status">
              <svg class="w-5 h-5 animate-spin qt-text-primary" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3" class="opacity-25" />
                <path d="M12 2a10 10 0 0110 10" stroke="currentColor" stroke-width="3" stroke-linecap="round" class="opacity-75" />
              </svg>
              <span class="qt-text-secondary">Rummaging through the wardrobe, pencil behind one ear…</span>
            </div>
          }
        </div>
      } @else if (summary(); as result) {
        @let count = cues().length;
        <div class="text-sm qt-text space-y-1">
          <p>{{ verdict() }}</p>
          <p class="text-xs qt-text-secondary">Reviewed by {{ result.reader }}</p>
          @if (result.failed > 0) {
            <p class="text-xs qt-text-warning">
              {{ result.failed }} garment{{ result.failed === 1 ? '' : 's' }} could not be read this time; run it again to try those.
            </p>
          }
          @if (count > 0 && stage() !== 'choose') {
            <p class="font-medium pt-2">Shall all {{ count }} be made, or would you rather choose?</p>
          }
        </div>

        <ul class="space-y-3">
          @for (cue of cues(); track cue.itemId) {
            <li
              class="border qt-border-default rounded-lg p-3 space-y-2 transition-opacity"
              [class.opacity-60]="stage() === 'choose' && !cue.chosen"
            >
              <div class="flex items-start gap-3">
                @if (stage() === 'choose') {
                  <input
                    type="checkbox"
                    [checked]="cue.chosen"
                    (change)="edit(cue.itemId, { chosen: $any($event.target).checked })"
                    [attr.aria-label]="'Apply the new cue for ' + cue.title"
                    class="qt-checkbox mt-1"
                  />
                }
                <div class="flex-1 min-w-0">
                  <div class="flex flex-wrap items-baseline gap-x-2">
                    <span class="text-sm font-medium qt-text">{{ cue.title }}</span>
                    <span class="text-xs qt-text-secondary">{{ cue.types.join(', ') }}</span>
                    <span class="qt-badge text-xs">{{ kindLabel[cue.kind] }}</span>
                  </div>
                  @if (cue.reason) {
                    <p class="text-xs qt-text-secondary mt-0.5">{{ cue.reason }}</p>
                  }
                </div>
              </div>
              <div class="space-y-2" [class.ml-7]="stage() === 'choose'">
                <p class="text-xs qt-text-secondary">
                  <span class="font-medium">Was:</span> @if (cue.currentPrompt) {{{ cue.currentPrompt }}} @else {<em>(blank)</em>}
                </p>
                <div>
                  <div class="flex items-center justify-between mb-1">
                    <label [attr.for]="id + '-cue-' + cue.itemId" class="qt-label text-xs">New cue</label>
                    <span class="text-xs qt-text-secondary">{{ cue.draft.length }}/{{ cueLimit }}</span>
                  </div>
                  <input
                    [id]="id + '-cue-' + cue.itemId"
                    type="text"
                    [value]="cue.draft"
                    [attr.maxlength]="cueLimit"
                    [disabled]="applying()"
                    (input)="edit(cue.itemId, { draft: $any($event.target).value })"
                    class="qt-input text-sm w-full"
                  />
                </div>
              </div>
            </li>
          }
        </ul>
      }

      <ng-container qtModalFooter>
        <div class="flex flex-wrap justify-end gap-2">
          @switch (stage()) {
            @case ('choose') {
              <button type="button" class="qt-button-ghost qt-button-sm mr-auto" (click)="toggleAll()">{{
                allChosen() ? 'Untick all' : 'Tick all'
              }}</button>
              <button type="button" class="qt-button-secondary" (click)="stage.set('decide')" [disabled]="busy()">Back</button>
              <button type="button" class="qt-button-primary" (click)="apply('chosen')" [disabled]="chosenCount() === 0 || busy()">{{
                applying() ? 'Inking…' : 'Apply ' + chosenCount() + ' chosen'
              }}</button>
            }
            @case ('decide') {
              @if (cues().length > 0) {
                <button type="button" class="qt-button-secondary" (click)="closed.emit()" [disabled]="busy()">Leave them as they are</button>
                <button type="button" class="qt-button-secondary" (click)="stage.set('choose')" [disabled]="busy()">Let me choose</button>
                <button type="button" class="qt-button-primary" (click)="apply('all')" [disabled]="busy()">{{
                  applying() ? 'Inking…' : 'Make all ' + cues().length
                }}</button>
              } @else {
                <button type="button" class="qt-button-primary" (click)="closed.emit()">Close</button>
              }
            }
            @default {
              <button type="button" class="qt-button-secondary" (click)="closed.emit()" [disabled]="busy()">Cancel</button>
              <button type="button" class="qt-button-primary" (click)="review()" [disabled]="busy()">{{
                stage() === 'reviewing' ? 'Reviewing…' : 'Begin the review'
              }}</button>
            }
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ImagePromptOptimizerModal {
  /** The wardrobe under review; only its own pieces are read. */
  readonly container = input.required<WardrobeContainer>();
  /** Its owner's name (a character, group or project), when known. */
  readonly ownerName = input<string>();

  readonly closed = output<void>();
  /** Cues were written, so the list should be read again. */
  readonly applied = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly id = clientUuid();
  protected readonly kindLabel = KIND_LABEL;
  protected readonly cueLimit = WARDROBE_IMAGE_PROMPT_MAX_LENGTH;
  protected readonly scope = computed(() => describeScope(this.container(), this.ownerName()));

  protected readonly stage = signal<Stage>('intro');
  protected readonly applying = signal(false);
  protected readonly busy = computed(() => this.stage() === 'reviewing' || this.applying());
  protected readonly error = signal<string | null>(null);
  protected readonly cues = signal<DraftRecommendation[]>([]);
  protected readonly summary = signal<{ examined: number; failed: number; reader: string } | null>(null);

  protected readonly verdict = computed(() => {
    const examined = this.summary()?.examined ?? 0;
    const count = this.cues().length;
    if (examined === 0) return 'There was nothing in the wardrobe to examine.';
    return count === 0
      ? `All ${examined} garments passed inspection; not a cue out of place.`
      : `${examined} garment${examined === 1 ? '' : 's'} examined; ${count} recommended for change.`;
  });
  protected readonly chosenCount = computed(() => this.cues().filter((cue) => cue.chosen).length);
  protected readonly allChosen = computed(() => this.chosenCount() === this.cues().length);

  private post<T>(action: 'optimize-image-prompts' | 'apply-image-prompts', body: unknown) {
    return fetchJson<T>(wardrobeCollectionActionUrl(this.container(), action), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  protected async review(): Promise<void> {
    this.stage.set('reviewing');
    this.error.set(null);
    const result = await this.post<OptimizeResponse>('optimize-image-prompts', {});
    if (!result.ok || !result.data) {
      this.error.set(result.error || 'The review could not be completed.');
      this.stage.set('intro');
      return;
    }
    const { examined, failedItemIds, provider, model, recommendations } = result.data;
    this.summary.set({ examined, failed: failedItemIds.length, reader: `${provider} • ${model}` });
    this.cues.set(recommendations.map((cue) => ({ ...cue, draft: cue.proposedPrompt, chosen: true })));
    this.stage.set('decide');
  }

  protected edit(itemId: string, changes: Partial<DraftRecommendation>): void {
    this.cues.update((cues) => cues.map((cue) => (cue.itemId === itemId ? { ...cue, ...changes } : cue)));
  }

  protected toggleAll(): void {
    const chosen = !this.allChosen();
    this.cues.update((cues) => cues.map((cue) => ({ ...cue, chosen })));
  }

  protected async apply(which: 'all' | 'chosen'): Promise<void> {
    const changes = this.cues()
      .filter((cue) => which === 'all' || cue.chosen)
      .map((cue) => ({ itemId: cue.itemId, imagePrompt: cue.draft.trim() }))
      .filter((change) => change.imagePrompt.length > 0);
    if (changes.length === 0) {
      this.toasts.warning('Nothing chosen to apply.');
      return;
    }
    this.applying.set(true);
    const result = await this.post<{ updated: number }>('apply-image-prompts', { changes });
    if (!result.ok || !result.data) {
      this.toasts.error(result.error || 'The portrait cues could not be saved.');
      this.applying.set(false);
      return;
    }
    const count = result.data.updated;
    this.toasts.success(count === 1 ? 'One portrait cue freshly inked.' : `${count} portrait cues freshly inked.`);
    this.applied.emit();
    this.closed.emit();
  }
}
