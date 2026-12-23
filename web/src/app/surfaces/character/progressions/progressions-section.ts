import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { deriveProgression, renderProgressionReport } from '@/lib/progressions/engine';
import { MAX_PROGRESSIONS_PER_CHARACTER, type Progression } from '@/lib/progressions/schema';
import { apiErrorMessage } from '@/lib/query/fetcher';

import { DeleteConfirmPopover } from '../../../ui/delete-confirm-popover';
import { Icon } from '../../../ui/icon';
import { ToastService } from '../../../ui/toast.service';
import { everySecond } from './every-second';
import { ProgressionEditorModal } from './progression-editor-modal';
import { injectCharacterProgressions, type ProgressionEntry } from './progressions-data';

const STATE_BADGE = {
  pending: { label: 'not yet begun', class: 'qt-badge qt-badge-info' },
  active: { label: 'in progress', class: 'qt-badge qt-badge-success' },
  complete: { label: 'complete', class: 'qt-badge qt-badge-warning' },
} as const;
/** An open-ended progression under way never completes; it only counts up. */
const OPEN_ENDED_BADGE = { label: 'counting up', class: 'qt-badge qt-badge-success' } as const;

/**
 * A character's timed conditions: the port of `ProgressionsSection`
 * (`components/characters/progressions/ProgressionsSection.tsx`).
 *
 * The line under each is rendered by the engine the server prompts with, at
 * this moment, so what is read here is what the character will read; it
 * ticks.
 */
@Component({
  selector: 'qt-progressions-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, Icon, ProgressionEditorModal],
  host: { class: 'block space-y-4' },
  template: `
    <div class="flex justify-between items-center">
      <div>
        <h3 class="qt-heading-4 qt-text">Progressions</h3>
        <p class="qt-text-small">
          Spans of time {{ characterName() }} is carrying — a gestation, a recharging weapon, a fermentation. Each turn, Quilltap works out how far along it is and tells them so, without the model having to do arithmetic or remember that time has passed. They live in the vault’s <code>metadata.json</code>, where a custom tool can read them and adjust them; the model itself never sets one.
        </p>
      </div>
      <button
        type="button"
        class="qt-button-primary flex-shrink-0"
        [disabled]="data.isArchived() || atCeiling()"
        [attr.title]="addRefusal()"
        (click)="creating.set(true)"
      >
        + Add Progression
      </button>
    </div>

    @if (data.isArchived()) {
      <p class="qt-text-small qt-text-secondary">{{ characterName() }} is archived, so this card is read-only. Rehydrate them to make changes.</p>
    }

    @if (data.invalidIds(); as lost) {
      @if (lost.length > 0) {
        <p class="qt-text-small qt-text-destructive">
          {{ lost.length === 1 ? 'One entry in' : lost.length + ' entries in' }} this character’s <code>metadata.json</code> could not be read and {{ lost.length === 1 ? 'is' : 'are' }} being skipped: @for (id of lost; track id; let first = $first) {{{ first ? '' : ', ' }}<code>{{ id }}</code>}. Editing the file directly is the way to mend {{ lost.length === 1 ? 'it' : 'them' }}.
        </p>
      }
    }

    @if (data.isLoading()) {
      <div class="text-center py-4 qt-text-secondary">Loading progressions...</div>
    } @else if (rows().length === 0) {
      <div class="qt-card text-center">
        <p class="qt-text-small mb-4">Nothing in progress. Add one and {{ characterName() }} will be told where it stands, every turn it matters.</p>
        <button type="button" class="qt-button-primary" [disabled]="data.isArchived()" (click)="creating.set(true)">Create First Progression</button>
      </div>
    } @else {
      <div class="space-y-3">
        @for (row of rows(); track row.entry.id) {
          @let id = row.entry.id;
          @let progression = row.entry.progression;
          <div class="qt-card hover:qt-bg-surface-hover transition">
            <div class="flex justify-between items-start">
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2 mb-1 flex-wrap">
                  <h4 class="qt-text-primary truncate">{{ progression.name }}</h4>
                  <code class="text-xs qt-text-secondary">{{ id }}</code>
                  <span [class]="row.badge.class">{{ row.badge.label }}</span>
                  @if (!progression.public) {
                    <span class="qt-badge qt-badge-secondary">private</span>
                  }
                </div>
                <p class="qt-text-small italic">{{ row.report }}</p>
              </div>
              <div class="flex items-center gap-1 ml-4">
                <button
                  type="button"
                  class="qt-button-icon qt-button-ghost"
                  title="Edit"
                  [attr.aria-label]="'Edit progression ' + progression.name"
                  [disabled]="data.isArchived()"
                  (click)="editing.set(row.entry)"
                >
                  <qt-icon name="pencil" class="w-4 h-4" />
                </button>
                <div class="relative">
                  <button
                    type="button"
                    class="qt-button-icon qt-button-ghost hover:qt-text-destructive"
                    title="Delete"
                    [attr.aria-label]="'Delete progression ' + progression.name"
                    [attr.aria-expanded]="deleting() === id"
                    [attr.aria-controls]="'delete-progression-' + id"
                    [disabled]="data.isArchived()"
                    (click)="deleting.set(deleting() === id ? null : id)"
                  >
                    <qt-icon name="trash" class="w-4 h-4" />
                  </button>
                  <qt-delete-confirm-popover
                    [popoverId]="'delete-progression-' + id"
                    align="end"
                    [open]="deleting() === id"
                    [message]="'Remove this progression? Any tool addressing &quot;' + id + '&quot; stops finding it.'"
                    confirmLabel="Delete progression"
                    [deleting]="data.removing()"
                    (cancelled)="deleting.set(null)"
                    (confirmed)="remove(id)"
                  />
                </div>
              </div>
            </div>
          </div>
        }
      </div>
    }

    @if (creating() || editing()) {
      <!-- A new form for each entry, so a half-typed one is never re-seated. -->
      @for (key of [editing()?.id ?? '']; track key) {
        <qt-progression-editor-modal
          [editing]="editing()"
          [existingIds]="ids()"
          [characterName]="characterName()"
          [saving]="data.saving()"
          (closed)="closeEditor()"
          (saved)="save($event)"
        />
      }
    }
  `,
})
export class ProgressionsSection {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();

  private readonly toasts = inject(ToastService);
  protected readonly data = injectCharacterProgressions(this.characterId);
  private readonly now = everySecond();

  protected readonly creating = signal(false);
  protected readonly editing = signal<ProgressionEntry | null>(null);
  protected readonly deleting = signal<string | null>(null);

  protected readonly ids = computed(() => this.data.entries().map(({ id }) => id));
  protected readonly atCeiling = computed(() => this.data.entries().length >= MAX_PROGRESSIONS_PER_CHARACTER);
  protected readonly addRefusal = computed(() =>
    this.data.isArchived()
      ? 'An archived character is a tombstone — rehydrate them first.'
      : this.atCeiling()
        ? `A character may carry at most ${MAX_PROGRESSIONS_PER_CHARACTER} progressions.`
        : null,
  );
  protected readonly rows = computed(() =>
    this.data.entries().map((entry) => {
      const derived = deriveProgression(entry.id, entry.progression, this.now());
      return {
        entry,
        badge: derived.openEnded && derived.state === 'active' ? OPEN_ENDED_BADGE : STATE_BADGE[derived.state],
        report: renderProgressionReport(entry.progression, derived),
      };
    }),
  );

  protected closeEditor(): void {
    this.creating.set(false);
    this.editing.set(null);
  }

  protected async save({ id, progression }: { id: string; progression: Progression }): Promise<void> {
    try {
      // Stamped here so the character's very next turn reports the change,
      // whatever the entry's own cadence.
      await this.data.save({ id, progression: { ...progression, updatedAt: new Date().toISOString() } });
      this.toasts.success(this.editing() ? 'Progression updated' : 'Progression added');
      this.closeEditor();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The progression could not be saved.'));
    }
  }

  protected async remove(id: string): Promise<void> {
    try {
      await this.data.remove(id);
      this.toasts.success('Progression removed');
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The progression could not be removed.'));
    } finally {
      this.deleting.set(null);
    }
  }
}
