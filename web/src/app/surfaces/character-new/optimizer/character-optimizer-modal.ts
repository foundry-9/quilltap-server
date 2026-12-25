import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output, signal } from '@angular/core';

import { resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage';
import type { OptimizerConnectionProfile } from '@/lib/ui/character/optimizer';

import { Icon } from '../../../ui/icon';
import { Modal, ModalTitle } from '../../../ui/modal';
import { OptimizerAnalysisSummary } from './analysis-summary';
import { OptimizerApplyConfirmation } from './apply-confirmation';
import { injectOptimizerRun } from './optimizer-run';
import { FIRST_CHOICES, OptimizerPreflight } from './preflight';
import { OptimizerProgress } from './run-progress';
import { OptimizerSuggestionCard } from './suggestion-card';

/** How long the last word stands before the dialog closes itself. */
const COMMISSIONED_MS = 1500;

/**
 * "Refine from Memories & Instructions": the character optimizer, from
 * preflight through progress and review to applying what was accepted. Nothing
 * reaches the character until the operator has accepted it and pressed Apply.
 *
 * `applied` says something may have been written, so the page reads itself
 * again: after a full success, and also when the dialog is closed after a try
 * that landed only in part.
 *
 * Closing asks before it throws away instructions or a review; a failed run
 * offers the way back to them; and a dossier written to the vault is announced
 * (`v5-0-cutover.md` §9, L12).
 */
@Component({
  selector: 'qt-character-optimizer-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Icon,
    Modal,
    ModalTitle,
    OptimizerAnalysisSummary,
    OptimizerApplyConfirmation,
    OptimizerPreflight,
    OptimizerProgress,
    OptimizerSuggestionCard,
  ],
  host: { class: 'contents' },
  template: `
    @let phase = run.phase();
    @let count = run.suggestions().length;
    <qt-modal
      #modal
      [headerless]="true"
      [busy]="run.loading() || run.applying()"
      [dirty]="dirty()"
      maxWidth="2xl"
      dialogClass="w-full h-[92cqh] !max-h-[92cqh] m-4"
      bodyClass="flex-1 min-h-0 flex flex-col"
      (closed)="leave()"
    >
      <div class="qt-dialog-header flex items-start justify-between flex-shrink-0">
        <div class="flex flex-col gap-0.5">
          <qt-modal-title titleClass="qt-dialog-title flex items-center gap-2">
            <qt-icon name="book" class="w-5 h-5 qt-text-brand" />
            Refine from Memories &amp; Instructions
          </qt-modal-title>
          <p class="qt-dialog-description">{{ characterName() }} &mdash; {{ subtitle() }}</p>
        </div>
        <button
          type="button"
          class="qt-button-icon qt-button-ghost disabled:opacity-50 flex-shrink-0"
          aria-label="Close"
          [disabled]="run.loading() || run.applying()"
          (click)="modal.requestClose()"
        >
          <qt-icon name="close" class="w-5 h-5" />
        </button>
      </div>

      <div class="flex-1 overflow-y-auto px-6 pt-5 pb-8 flex flex-col gap-5">
        @if (run.failedPasses().length > 0 && (phase === 'review' || phase === 'suggestions-file-written')) {
          <div class="qt-card p-3 flex flex-col gap-1">
            <p class="qt-body-sm">Some passes came to grief, and these proposals are the poorer for want of them:</p>
            <ul class="qt-caption list-disc pl-5">
              @for (failed of run.failedPasses(); track $index) {
                <li>{{ failed.label }}: {{ failed.error }}</li>
              }
            </ul>
          </div>
        }
        @switch (phase) {
          @case ('preflight') {
            <qt-optimizer-preflight [(choices)]="choices" [profiles]="profiles()" [profileId]="profileId()" [vaultAvailable]="vaultAvailable()" />
          }

          @case ('progress') {
            <div class="flex flex-col gap-4">
              <div class="flex flex-col gap-1">
                <h3 class="qt-section-title text-sm">{{ choices().useMemories ? 'Consulting the Memoirs' : 'Studying Your Instructions' }}</h3>
                <p class="qt-section-subtitle text-xs">The automata are at their labours. Please stand by.</p>
              </div>

              <qt-optimizer-progress
                [step]="run.step()"
                [startedAt]="run.startedAt()"
                [passes]="run.passes()"
                [useMemories]="choices().useMemories"
                [instructionsGiven]="hasInstructions()"
              />

              @if (memoriesRead(); as read) {
                <p class="qt-caption text-center">{{ read }}</p>
              }
              @if (run.analysis(); as analysis) {
                <qt-optimizer-analysis [analysis]="analysis" [memoryCount]="run.memoryCount()" [instructionsGiven]="hasInstructions()" />
              }

              @if (run.noSuggestions() && !run.loading()) {
                <div class="qt-card p-4 text-center flex flex-col items-center gap-3">
                  <qt-icon name="check-circle" class="w-10 h-10 qt-text-secondary" />
                  <p class="qt-body-sm qt-text-secondary leading-relaxed max-w-sm">{{ run.noSuggestions() }}</p>
                  <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()">Close</button>
                </div>
              }
              @if (run.error(); as message) {
                <div class="qt-card p-3 qt-border-destructive/30 qt-bg-destructive/5">
                  <p class="text-sm qt-text-destructive">{{ message }}</p>
                </div>
                @if (!run.loading()) {
                  <div>
                    <button type="button" class="qt-button-secondary qt-button-sm" (click)="run.turnTo('preflight')">Back</button>
                  </div>
                }
              }
            </div>
          }

          @case ('review') {
            <div class="flex flex-col gap-4 flex-1 min-h-0">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-1.5">
                  @for (suggestion of run.suggestions(); track suggestion.id) {
                    <button
                      type="button"
                      class="rounded-full transition-all"
                      [class]="dotClass(suggestion.id, $index)"
                      [attr.aria-label]="'Go to suggestion ' + ($index + 1)"
                      (click)="run.goTo($index)"
                    ></button>
                  }
                </div>
                <span class="qt-caption">{{ reviewed() }} of {{ count }} reviewed</span>
              </div>

              <!-- Tracked by the suggestion, so each has a card of its own. -->
              @for (suggestion of shown(); track suggestion.id) {
                <qt-optimizer-suggestion-card
                  [suggestion]="suggestion"
                  [decision]="run.decisions().get(suggestion.id)"
                  [edit]="run.edits().get(suggestion.id)"
                  [draft]="run.drafts().get(suggestion.id)"
                  [index]="run.index()"
                  [total]="count"
                  (decided)="run.decide(suggestion.id, $event)"
                  (drafted)="run.setDraft(suggestion.id, $event)"
                  (amended)="run.amend(suggestion.id, $event)"
                />
              }

              @if (reviewed() === count && run.index() < count - 1) {
                <div class="text-center">
                  <button type="button" class="qt-action text-xs" (click)="run.turnTo('apply')">All proposals reviewed — proceed to Apply Changes</button>
                </div>
              }
            </div>
          }

          @case ('suggestions-file-written') {
            <div class="flex flex-col items-center gap-4 py-8 text-center">
              <div class="w-14 h-14 rounded-full qt-bg-success/10 flex items-center justify-center">
                <qt-icon name="file" class="w-8 h-8 qt-text-success" />
              </div>
              <div class="flex flex-col gap-1">
                <h3 class="qt-section-title">Suggestions Inscribed</h3>
                <p class="qt-section-subtitle text-sm max-w-md">
                  A dossier of {{ count }} {{ count === 1 ? 'proposal has' : 'proposals have' }} been deposited in {{ characterName() }}&rsquo;s vault. Author and character are invited to peruse, deliberate, and commission refinements in their own good time.
                </p>
                @if (run.filePath(); as path) {
                  <p class="qt-caption mt-2 font-mono text-xs break-all">{{ path }}</p>
                }
              </div>
            </div>
          }

          @case ('apply') {
            @if (commissioned()) {
              <div class="flex flex-col items-center gap-4 py-8 text-center">
                <div class="w-14 h-14 rounded-full qt-bg-success/10 flex items-center justify-center">
                  <qt-icon name="check" class="w-8 h-8 qt-text-success" />
                </div>
                <div class="flex flex-col gap-1">
                  <h3 class="qt-section-title">Refinements Commissioned</h3>
                  <p class="qt-section-subtitle text-sm">
                    The amendments have been inscribed into {{ characterName() }}&rsquo;s permanent record with all due ceremony. The character is now the beneficiary of your editorial wisdom.
                  </p>
                </div>
              </div>
            } @else {
              <qt-optimizer-apply-confirmation
                [changes]="run.accepted()"
                [applying]="run.applying()"
                (confirmed)="apply()"
                (back)="run.turnTo('review')"
              />
              @if (run.error(); as message) {
                <div class="qt-card p-3 qt-border-destructive/30 qt-bg-destructive/5">
                  <p class="text-sm qt-text-destructive">{{ message }}</p>
                </div>
              }
            }
          }
        }
      </div>

      @if (phase === 'preflight') {
        <div class="qt-dialog-footer qt-dialog-footer-default flex justify-between flex-shrink-0">
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary disabled:opacity-50" [disabled]="!canStart()" (click)="start()">
            <qt-icon name="book" class="w-4 h-4" />
            Commence Refinement
          </button>
        </div>
      }
      @if (phase === 'review') {
        <div class="qt-dialog-footer qt-dialog-footer-default flex flex-col gap-2 flex-shrink-0">
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="qt-button-ghost qt-button-sm disabled:opacity-30"
              [disabled]="run.index() === 0"
              (click)="run.goTo(run.index() - 1)"
            >
              <qt-icon name="chevron-left" class="w-4 h-4" />
              Previous
            </button>
            <div class="flex-1"></div>
            @if (run.index() < count - 1) {
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="run.goTo(run.index() + 1)">
                Next
                <qt-icon name="chevron-right" class="w-4 h-4" />
              </button>
            } @else {
              <button type="button" class="qt-button-primary qt-button-sm" (click)="run.turnTo('apply')">
                Review Changes
                <qt-icon name="chevron-right" class="w-4 h-4" />
              </button>
            }
          </div>
          <div class="flex items-center justify-between">
            <span class="qt-caption">{{ run.accepted().length }} {{ run.accepted().length === 1 ? 'change' : 'changes' }} accepted so far</span>
            <button type="button" class="qt-button-primary" (click)="run.turnTo('apply')">Review &amp; Apply Changes</button>
          </div>
        </div>
      }
    </qt-modal>
  `,
})
export class CharacterOptimizerModal {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  readonly profiles = input.required<readonly OptimizerConnectionProfile[]>();
  readonly defaultConnectionProfileId = input<string>();
  /** The character has a vault, so the proposals can be filed there instead. */
  readonly vaultAvailable = input(false);

  readonly closed = output<void>();
  /** Something may have been written to the character. */
  readonly applied = output<void>();

  protected readonly run = injectOptimizerRun(() => this.characterId());
  protected readonly choices = signal(FIRST_CHOICES);
  protected readonly commissioned = signal(false);
  private readonly tried = signal(false);
  private timer: ReturnType<typeof setTimeout> | undefined;

  // The shared rule, so a deleted character default is never preselected (#246).
  protected readonly profileId = computed(
    () =>
      this.choices().profileId ||
      (resolveDefaultConnectionProfileId({ defaultConnectionProfileId: this.defaultConnectionProfileId() }, [...this.profiles()]) ??
        this.profiles()[0]?.id ??
        ''),
  );
  protected readonly hasInstructions = computed(() => this.choices().instructions.trim().length > 0);
  protected readonly canStart = computed(() => !!this.profileId() && (this.choices().useMemories || this.hasInstructions()));

  protected readonly shown = computed(() => {
    const current = this.run.current();
    return current ? [current] : [];
  });
  protected readonly reviewed = computed(() => this.run.suggestions().filter(({ id }) => this.run.decisions().has(id)).length);

  protected readonly dirty = computed(() => {
    switch (this.run.phase()) {
      case 'preflight':
        return this.hasInstructions();
      case 'progress':
        return this.hasInstructions() && !this.run.noSuggestions();
      case 'suggestions-file-written':
        return false;
      default:
        return !this.commissioned();
    }
  });

  protected readonly subtitle = computed(() => {
    const count = this.run.suggestions().length;
    switch (this.run.phase()) {
      case 'preflight':
        return 'Configure & commence the refinement proceedings';
      case 'progress':
        return this.choices().useMemories ? 'The automata are consulting the memoirs…' : 'The automata are studying your instructions…';
      case 'review':
        return `Review ${count} proposed ${count === 1 ? 'amendment' : 'amendments'}`;
      case 'apply':
        return 'Confirm amendments for commission';
      case 'suggestions-file-written':
        return 'Suggestions inscribed in the vault';
    }
  });

  protected readonly memoriesRead = computed(() => {
    const read = this.run.memoryCount();
    const matched = this.run.filteredCount();
    if (read === 0) return null;
    return matched > read
      ? `${matched} ${matched === 1 ? 'memoir' : 'memoirs'} matched; top ${read} selected for analysis`
      : `${read} ${read === 1 ? 'memory' : 'memories'} retrieved from the Commonplace Book`;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  protected dotClass(id: string, index: number): string {
    if (index === this.run.index()) return 'w-6 h-2.5 qt-bg-primary';
    const decision = this.run.decisions().get(id);
    if (!decision) return 'w-2.5 h-2.5 qt-bg-muted-foreground/30 hover:qt-bg-muted-foreground/60';
    return decision === 'rejected' ? 'w-2.5 h-2.5 qt-bg-destructive/60' : 'w-2.5 h-2.5 qt-bg-success/60';
  }

  protected start(): void {
    if (!this.canStart()) return;
    const { instructions, useMemories, maxMemories, searchQuery, useSemanticSearch, sinceDate, beforeDate, saveToVault } = this.choices();
    void this.run.start({
      connectionProfileId: this.profileId(),
      filters: { maxMemories, searchQuery, useSemanticSearch, sinceDate: sinceDate || null, beforeDate: beforeDate || null },
      outputMode: this.vaultAvailable() && saveToVault ? 'suggestions-file' : 'apply',
      sources: { useMemories, instructions: instructions.trim() },
    });
  }

  protected async apply(): Promise<void> {
    this.tried.set(true);
    if (!(await this.run.apply())) return;
    this.commissioned.set(true);
    this.timer = setTimeout(() => this.applied.emit(), COMMISSIONED_MS);
  }

  /** The shell closes the dialog: after a try at applying, the page must read itself again. */
  protected leave(): void {
    if (this.tried()) this.applied.emit();
    else this.closed.emit();
  }
}
