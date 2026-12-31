import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, inject, viewChild } from '@angular/core';

import { Modal, ModalFooter } from '../../ui/modal';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { SceneCloseDraft } from './scene-close-draft';
import { StandingFactsDiff } from './standing-facts-diff';

const SUBTITLES = {
  items: 'What happened, and who is to know of it',
  standing: 'The standing facts, amended',
  confirm: 'One last look before the ink dries',
  undone: 'Closed, though not without a hitch',
} as const;

/**
 * Closing a stretch of the chat by hand: the items, as they are drafted; the standing
 * facts, where something changed for more than its witnesses; and a last look at what
 * is filed and where. Opened by name with the line it runs through:
 * `SalonDialogs.open('scene-close', { throughMessageId })`.
 */
@Component({
  selector: 'qt-scene-close-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, StandingFactsDiff],
  providers: [SceneCloseDraft],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Close the scene"
      [subtitle]="subtitle()"
      maxWidth="3xl"
      [busy]="draft.busy()"
      [dirty]="draft.dirty()"
      (closed)="dialog.close()"
    >
      @switch (draft.step()) {
        @case ('items') {
          <div class="space-y-4">
            <div>
              <label for="scene-close-title" class="qt-label block">Title</label>
              <input
                #title
                id="scene-close-title"
                class="qt-input w-full"
                placeholder="A few words for the divider"
                [value]="draft.title()"
                (input)="draft.title.set(title.value)"
              />
              <p class="qt-text-small qt-text-secondary">Shown to everyone in the chat: draw it only from what the whole room heard.</p>
            </div>

            @if (draft.drafting()) {
              <div class="flex items-center gap-3 qt-text-small">
                <span>The record-keeper is reading{{ toGo() }}…</span>
                <button type="button" class="qt-button qt-button-secondary" (click)="draft.stop()">Stop</button>
              </div>
            } @else if (draft.draftError(); as reason) {
              <div class="flex items-center gap-3 qt-text-small">
                <p class="qt-text-destructive">{{ reason }}</p>
                <button type="button" class="qt-button qt-button-secondary" (click)="draft.tryAgain()">Try again</button>
              </div>
            }
            @if (draft.sweptLeads().length > 0) {
              <div class="qt-card p-3 qt-text-small">
                A daily sweep has already filed from part of this stretch: {{ draft.sweptLeads().join(' · ') }}. Take care not to file them twice.
              </div>
            }
            @if (draft.items().length === 0 && !draft.drafting()) {
              <p class="qt-text-small qt-text-secondary">No items. Add one by hand, or dismiss the stretch.</p>
            }

            <ul class="space-y-3">
              @for (item of draft.items(); track item.key) {
                <li class="qt-card p-3 space-y-2">
                  <div class="flex gap-2">
                    <input
                      #lead
                      aria-label="Lead"
                      class="qt-input flex-1 font-semibold"
                      [value]="item.lead"
                      (input)="draft.update(item.key, { lead: lead.value })"
                    />
                    <button
                      type="button"
                      class="qt-button qt-button-ghost hover:qt-text-destructive"
                      aria-label="Remove item"
                      (click)="draft.remove(item.key)"
                    >
                      Remove
                    </button>
                  </div>
                  <textarea
                    #text
                    aria-label="Item text"
                    class="qt-textarea w-full"
                    rows="3"
                    [value]="item.text"
                    (input)="draft.update(item.key, { text: text.value })"
                  ></textarea>
                  <div class="flex flex-wrap gap-1 items-center" role="group" aria-label="Witnesses">
                    <span class="qt-text-small qt-text-secondary mr-1">Witnesses:</span>
                    @for (character of draft.characters(); track character.id) {
                      @let heard = item.witnessCharacterIds.includes(character.id);
                      <button
                        type="button"
                        class="qt-badge"
                        [class]="heard ? 'qt-badge-primary' : 'qt-badge-outline'"
                        [attr.aria-pressed]="heard"
                        (click)="draft.toggle(item, 'witnessCharacterIds', character.id)"
                      >{{ character.name }}</button>
                    }
                  </div>
                  <div class="flex flex-wrap gap-1 items-center" role="group" aria-label="Also file to">
                    <span class="qt-text-small qt-text-secondary mr-1">Also file to:</span>
                    @for (scope of draft.scopes(); track scope.key) {
                      @let chosen = item.scopeKeys.includes(scope.key);
                      <button
                        type="button"
                        class="qt-badge"
                        [class]="chosen ? 'qt-badge-primary' : 'qt-badge-outline'"
                        [disabled]="!!scope.refusal"
                        [attr.title]="scope.refusal ?? (scope.hasHistory ? null : 'Starts a history for it, with the daily sweep off')"
                        [attr.aria-pressed]="chosen"
                        (click)="draft.toggle(item, 'scopeKeys', scope.key)"
                      >{{ scope.label }}{{ item.suggestedScopes.includes(scope.key) ? ' (suggested)' : '' }}</button>
                    }
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <label class="flex items-center gap-1 qt-text-small">
                      <input
                        #changed
                        type="checkbox"
                        class="qt-checkbox"
                        [checked]="item.worldChangeOn"
                        (change)="draft.setWorldChange(item, changed.checked)"
                      />
                      World change
                    </label>
                    @if (item.worldChangeOn) {
                      <input
                        #fact
                        aria-label="The fact that is now true"
                        class="qt-input flex-1"
                        placeholder="What is now true, in one sentence"
                        [value]="item.worldChange ?? ''"
                        (input)="draft.update(item.key, { worldChange: fact.value })"
                      />
                    }
                  </div>
                </li>
              }
            </ul>
            <button type="button" class="qt-button qt-button-secondary" [disabled]="draft.drafting()" (click)="draft.addItem()">Add an item</button>
          </div>
        }
        @case ('standing') {
          <div class="space-y-4">
            @if (draft.proposing()) {
              <p class="qt-text-small">Drafting the amended standing facts…</p>
            } @else if (draft.proposals().length === 0) {
              <p class="qt-text-small qt-text-secondary">No change to any standing facts could be proposed.</p>
            }
            @for (one of draft.unread(); track $index) {
              <p class="qt-text-small qt-text-warning">No amendment is offered to the standing facts of {{ one.label }}. {{ one.reason }}</p>
            }
            @for (proposal of draft.proposals(); track $index) {
              <div class="qt-card p-3 space-y-2">
                <div class="qt-label">{{ proposal.label }}</div>
                <qt-standing-facts-diff
                  [current]="proposal.current"
                  [proposed]="proposal.proposed"
                  [label]="'Standing facts for ' + proposal.label"
                  (edited)="draft.editProposal($index, $event)"
                />
              </div>
            }
          </div>
        }
        @case ('confirm') {
          @let sum = draft.summary();
          <div class="space-y-2 qt-text-small">
            <p>{{ countLine() }}</p>
            @for (scope of sum.wider; track scope.key) {
              @if (scope.unread) {
                <p>{{ scope.count }} {{ scope.count === 1 ? 'item is' : 'items are' }} bound for {{ scope.label }}, which could not be read a moment ago. Should it refuse the delivery too, you will be told.</p>
              } @else {
                <p>{{ scope.count }} {{ scope.count === 1 ? 'item is' : 'items are' }} filed to {{ scope.label }}{{ scope.startsHistory ? ' (a history is started for it, with the daily sweep off)' : '' }}.</p>
              }
            }
            @if (draft.proposals().length > 0) {
              <p>The standing facts of {{ amended() }} are amended as shown.</p>
            }
            @if (draft.stoppedShort()) {
              <p>Drafting was stopped, so the close runs only through the last part drafted.</p>
            }
          </div>
        }
        @case ('undone') {
          @if (draft.undone(); as left) {
            <div class="space-y-2 qt-text-small" role="alert">
              <p>The scene is closed, but not everything in it reached its proper shelf.</p>
              @for (one of left.failed; track $index) {
                <p class="qt-text-warning">The entry for {{ one.label }} could not be filed. {{ one.reason }}</p>
              }
              @for (one of left.standingFailed; track $index) {
                <p class="qt-text-warning">The standing facts of {{ one.label }} were not amended. {{ one.reason }} Once that is mended, the change is yours to write into its standing.md.</p>
              }
              @if (left.sweepsUntold) {
                <p class="qt-text-warning">The daily sweeps have not had word to pass over this stretch, and may yet file from it.</p>
              }
              @if (left.failed.length > 0 && !left.sweepsUntold) {
                <p>No sweep will come round for a missing entry. Mend what ails the history and try again; or leave it, and copy the items out by hand from the record behind the scene's divider.</p>
              }
            </div>
          }
        }
      }

      <ng-container qtModalFooter>
        <div class="flex flex-wrap justify-between gap-2 w-full">
          @if (draft.step() === 'undone') {
            <span></span>
            <div class="flex gap-2">
              <button
                #doneButton
                type="button"
                class="qt-button"
                [class]="draft.canRefile() ? 'qt-button-secondary' : 'qt-button-primary'"
                [disabled]="draft.busy()"
                (click)="leave($event)"
              >Done</button>
              @if (draft.canRefile()) {
                <button
                  #tryAgainButton
                  type="button"
                  class="qt-button qt-button-primary"
                  [disabled]="draft.busy()"
                  (click)="draft.refile()"
                >{{ draft.busy() ? 'Trying again…' : 'Try again' }}</button>
              }
            </div>
          } @else {
            <button type="button" class="qt-button qt-button-secondary" [disabled]="draft.busy() || draft.drafting()" (click)="draft.dismiss()">
              Dismiss the stretch
            </button>
            <div class="flex gap-2">
              @if (draft.step() !== 'items') {
                <button type="button" class="qt-button qt-button-secondary" [disabled]="draft.busy()" (click)="draft.step.set('items')">Back</button>
              }
              @switch (draft.step()) {
                @case ('items') {
                  <button type="button" class="qt-button qt-button-primary" [disabled]="draft.drafting() || draft.busy()" (click)="draft.next()">
                    {{ draft.needsStanding() ? 'Next: standing facts' : 'Next: confirm' }}
                  </button>
                }
                @case ('standing') {
                  <button type="button" class="qt-button qt-button-primary" [disabled]="draft.proposing() || draft.busy()" (click)="draft.step.set('confirm')">
                    Next: confirm
                  </button>
                }
                @case ('confirm') {
                  <button type="button" class="qt-button qt-button-primary" [disabled]="draft.busy()" (click)="confirm($event)">Close the scene</button>
                }
              }
            </div>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class SceneCloseDialog {
  protected readonly dialog = inject<SalonDialogRef<{ throughMessageId: string }>>(SalonDialogRef);
  protected readonly draft = inject(SceneCloseDraft);
  private readonly doneButton = viewChild<ElementRef<HTMLButtonElement>>('doneButton');
  private readonly tryAgainButton = viewChild<ElementRef<HTMLButtonElement>>('tryAgainButton');

  protected readonly subtitle = computed(() => SUBTITLES[this.draft.step()]);
  protected readonly toGo = computed(() => {
    const more = this.draft.slicesRemaining();
    return more > 0 ? ` (${more} more ${more === 1 ? 'part' : 'parts'} to go)` : '';
  });
  protected readonly countLine = computed(() => {
    const { count } = this.draft.summary();
    if (count === 0) return 'No items will be filed; the stretch is closed with nothing in it.';
    return `${count} ${count === 1 ? 'item goes' : 'items go'} to the memories of ${count === 1 ? 'its' : 'their'} witnesses.`;
  });
  protected readonly amended = computed(() => this.draft.proposals().map((p) => p.label).join(', '));

  constructor() {
    this.draft.begin(inject(SalonSession).chatId(), this.dialog.payload.throughMessageId, () => this.dialog.close());
    afterRenderEffect(() => {
      if (this.draft.step() !== 'undone' || this.draft.busy()) return;
      const target = (this.draft.canRefile() ? this.tryAgainButton() : this.doneButton())?.nativeElement;
      if (!target) return;
      const modal = target.closest('[data-qt-modal]');
      const active = document.activeElement;
      const insideOrNowhere = !active || active.tagName === 'BODY' || (modal?.contains(active) ?? false);
      if (insideOrNowhere) target.focus();
    });
  }

  /** This button stands where Next stood: the second half of a double click there files nothing. */
  protected confirm(event: MouseEvent): void {
    if (event.detail < 2) void this.draft.confirm();
  }

  /** Done can stand where the button just pressed stood: ignore the second half of a double click. */
  protected leave(event: MouseEvent): void {
    if (event.detail < 2) this.dialog.close();
  }
}
