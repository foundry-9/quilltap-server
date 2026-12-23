import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { RenamePreviewResponse, RenameRequestBody, ReplacementPair } from '@/lib/ui/character/rename';
import { clientUuid } from '@/lib/utils/client-uuid';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { characterRequest } from './character-request';
import { elementId } from './element-id';

/** Rows of the preview drawn; the rest are counted. */
const ROWS_SHOWN = 100;

/**
 * Renames a character wherever they are named, and any aliases with them,
 * behind a preview of every change. The port of `RenameReplaceTab`
 * (`components/characters/RenameReplaceTab.tsx`).
 *
 * The preview is kept with the request it was made from (#240): it is shown,
 * and may be carried out, only while the fields still make that request.
 */
@Component({
  selector: 'qt-rename-replace',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block space-y-6' },
  template: `
    <div class="qt-bg-card border qt-border-default rounded-lg p-4">
      <h3 class="qt-text-section mb-4 qt-text">Rename Character</h3>
      <p class="text-sm qt-text-muted mb-4">
        Change this character's name across all associated data including details, physical descriptions, memories, and chat conversations.
      </p>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
        <div>
          <label [attr.for]="id + '-current-name'" class="block qt-text-label mb-2 qt-text">Current Name</label>
          <input [id]="id + '-current-name'" type="text" class="qt-input qt-bg-muted" [value]="characterName()" disabled />
        </div>
        <div>
          <label [attr.for]="id + '-new-name'" class="block qt-text-label mb-2 qt-text">New Name</label>
          <input
            #newNameField
            [id]="id + '-new-name'"
            type="text"
            class="qt-input"
            placeholder="Enter new name"
            [value]="newName()"
            (input)="newName.set(newNameField.value)"
          />
        </div>
      </div>

      <label class="flex items-center gap-2 text-sm qt-text">
        <input
          #cased
          type="checkbox"
          class="w-4 h-4 rounded qt-border-default qt-text-brand qt-focus-ring"
          [checked]="caseSensitive()"
          (change)="caseSensitive.set(cased.checked)"
        />
        Case sensitive matching
      </label>
    </div>

    <div class="qt-bg-card border qt-border-default rounded-lg p-4">
      <div class="flex items-center justify-between mb-4">
        <div>
          <h3 class="qt-text-section qt-text">Additional Replacements</h3>
          <p class="text-sm qt-text-muted">Replace nicknames, aliases, or other terms associated with this character.</p>
        </div>
        <button type="button" class="px-3 py-1.5 text-sm qt-button-primary flex items-center gap-1" (click)="addPair()">
          <qt-icon name="plus" class="w-4 h-4" />
          Add
        </button>
      </div>

      @if (pairs().length === 0) {
        <p class="text-sm qt-text-secondary italic py-4 text-center">No additional replacements. Click "Add" to add nicknames or aliases to replace.</p>
      } @else {
        <div class="space-y-3">
          @for (pair of pairs(); track pair.id) {
            <div class="flex items-start gap-3 p-3 qt-bg-muted rounded-lg">
              <div class="flex-1 grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label [attr.for]="id + '-find-' + pair.id" class="block qt-text-label-xs mb-1 qt-text-muted">Find</label>
                  <input
                    #find
                    [id]="id + '-find-' + pair.id"
                    type="text"
                    [class]="pairFieldClass"
                    placeholder="e.g., Snips"
                    [value]="pair.oldValue"
                    (input)="editPair(pair.id, { oldValue: find.value })"
                  />
                </div>
                <div>
                  <label [attr.for]="id + '-replace-' + pair.id" class="block qt-text-label-xs mb-1 qt-text-muted">Replace with</label>
                  <input
                    #replace
                    [id]="id + '-replace-' + pair.id"
                    type="text"
                    [class]="pairFieldClass"
                    placeholder="e.g., Ace"
                    [value]="pair.newValue"
                    (input)="editPair(pair.id, { newValue: replace.value })"
                  />
                </div>
              </div>
              <div class="flex flex-col items-center gap-2 pt-5">
                <label class="flex items-center gap-1 text-xs qt-text-muted" title="Case sensitive">
                  <input
                    #pairCased
                    type="checkbox"
                    class="w-3 h-3 rounded qt-border-default qt-text-brand"
                    [checked]="pair.caseSensitive"
                    (change)="editPair(pair.id, { caseSensitive: pairCased.checked })"
                  />
                  Aa
                </label>
                <button type="button" class="p-1 qt-text-destructive hover:qt-text-destructive/80" title="Remove" aria-label="Remove" (click)="removePair(pair.id)">
                  <qt-icon name="close" class="w-4 h-4" />
                </button>
              </div>
            </div>
          }
        </div>
      }
    </div>

    @if (error(); as message) {
      <div class="qt-alert-error px-4 py-3 rounded-lg border">{{ message }}</div>
    }

    <div class="flex gap-3">
      <button
        type="button"
        class="flex-1 px-4 py-2.5 qt-bg-muted qt-text rounded-lg hover:qt-bg-muted disabled:opacity-50 disabled:cursor-not-allowed font-medium"
        [disabled]="!hasInput() || loading() || executing()"
        (click)="makePreview()"
      >
        {{ loading() ? 'Loading Preview...' : 'Preview Changes' }}
      </button>
    </div>

    @if (preview(); as shown) {
      <div class="qt-bg-card border qt-border-default rounded-lg p-4">
        <h3 class="qt-text-section mb-4 qt-text">Preview Results</h3>

        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 mb-4">
          @for (one of tally(); track one.label) {
            <div class="qt-bg-muted rounded p-3 text-center">
              <div class="qt-heading-2" [class]="one.class">{{ one.count }}</div>
              <div class="text-xs qt-text-muted">{{ one.label }}</div>
            </div>
          }
          <div class="qt-bg-info/10 rounded p-3 text-center border qt-border-info">
            <div class="qt-heading-2 qt-text-info">{{ shown.summary.total }}</div>
            <div class="text-xs qt-text-info font-medium">Total</div>
          </div>
        </div>

        @if (shown.replacements.length > 0) {
          <div class="mb-4">
            <h4 class="qt-text-label mb-2 qt-text">Replacements ({{ shown.replacements.length }})</h4>
            <div class="max-h-80 overflow-y-auto border qt-border-default rounded-lg">
              <table class="w-full text-sm">
                <thead class="qt-bg-muted sticky top-0">
                  <tr>
                    <th class="text-left px-3 py-2 qt-text-muted">Location</th>
                    <th class="text-left px-3 py-2 qt-text-muted">Field</th>
                    <th class="text-left px-3 py-2 qt-text-muted">Change</th>
                    <th class="text-left px-3 py-2 qt-text-muted">Context</th>
                  </tr>
                </thead>
                <tbody class="divide-y qt-divide-default">
                  @for (row of rows(); track $index) {
                    <tr class="hover:qt-bg-muted">
                      <td class="px-3 py-2 qt-text">{{ row.location }}</td>
                      <td class="px-3 py-2 qt-text-secondary font-mono text-xs">{{ row.field }}</td>
                      <td class="px-3 py-2">
                        <span class="qt-text-destructive line-through">{{ row.oldText }}</span>
                        <span class="mx-1 qt-text-secondary">→</span>
                        <span class="qt-text-success">{{ row.newText }}</span>
                      </td>
                      <td class="px-3 py-2 qt-text-secondary text-xs max-w-xs truncate" [attr.title]="row.context ?? null">{{ row.context }}</td>
                    </tr>
                  }
                </tbody>
              </table>
              @if (shown.replacements.length > rows().length) {
                <div class="px-3 py-2 qt-bg-muted text-sm qt-text-muted text-center">...and {{ shown.replacements.length - rows().length }} more</div>
              }
            </div>
          </div>
        } @else {
          <div class="text-center py-8 qt-text-secondary">No occurrences found for the specified replacements.</div>
        }

        @if (shown.summary.total > 0) {
          <button
            type="button"
            class="w-full px-4 py-3 qt-button-primary rounded-lg disabled:opacity-50 disabled:cursor-not-allowed font-medium"
            [disabled]="executing() || loading()"
            (click)="execute(shown)"
          >
            {{ executing() ? 'Executing...' : 'Execute ' + shown.summary.total + ' Replacements' }}
          </button>
        }
      </div>
    }

    <div class="qt-alert-info border rounded-lg p-4">
      <h4 class="qt-text-label mb-2">How this works</h4>
      <ul class="text-sm space-y-1 list-disc list-inside">
        <li>Enter a new name to rename the character across all associated data</li>
        <li>Add additional replacements for nicknames or aliases (e.g., "Snips" → "Ace")</li>
        <li>Click "Preview Changes" to see what will be affected before making changes</li>
        <li>All replacements are made within: character details, physical descriptions, memories, and chat conversations</li>
        <li>Only data directly associated with this character will be modified</li>
      </ul>
    </div>
  `,
})
export class RenameReplace {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** The changes were made: what shows the character's data must read it again. */
  readonly renamed = output<void>();

  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  protected readonly id = elementId('rename');
  protected readonly pairFieldClass =
    'w-full px-2 py-1.5 text-sm border qt-border-default qt-bg-card qt-text rounded focus:outline-none focus:ring-1 qt-focus-ring';
  protected readonly newName = signal('');
  protected readonly caseSensitive = signal(false);
  protected readonly pairs = signal<ReplacementPair[]>([]);
  protected readonly loading = signal(false);
  protected readonly executing = signal(false);
  protected readonly error = signal<string | null>(null);

  /** The request the fields make: the extra pairs filled in, and the rename once a new name is given. */
  private readonly request = computed<Omit<RenameRequestBody, 'dryRun'>>(() => {
    const newValue = this.newName().trim();
    return {
      additionalReplacements: this.pairs()
        .filter((pair) => pair.oldValue.trim() && pair.newValue.trim())
        .map(({ oldValue, newValue: value, caseSensitive }) => ({ oldValue, newValue: value, caseSensitive })),
      ...(newValue && { primaryRename: { oldValue: this.characterName(), newValue, caseSensitive: this.caseSensitive() } }),
    };
  });
  private readonly requestKey = computed(() => JSON.stringify(this.request()));
  protected readonly hasInput = computed(() => !!this.request().primaryRename || this.request().additionalReplacements.length > 0);

  private readonly made = signal<{ key: string; data: RenamePreviewResponse } | null>(null);
  protected readonly preview = computed(() => {
    const made = this.made();
    return made && made.key === this.requestKey() ? made.data : null;
  });
  protected readonly rows = computed(() => this.preview()?.replacements.slice(0, ROWS_SHOWN) ?? []);
  protected readonly tally = computed(() => {
    const summary = this.preview()?.summary;
    if (!summary) return [];
    return [
      { label: 'Character Fields', count: summary.characterFields, class: 'qt-text-info' },
      { label: 'Descriptions', count: summary.physicalDescriptions, class: 'qt-text-brand' },
      { label: 'Memories', count: summary.memories, class: 'qt-text-success' },
      { label: 'Chat Titles', count: summary.chatTitles, class: 'qt-text-warning' },
      { label: 'Messages', count: summary.chatMessages, class: 'qt-text-destructive' },
    ];
  });

  protected addPair(): void {
    this.pairs.update((pairs) => [...pairs, { id: clientUuid(), oldValue: '', newValue: '', caseSensitive: false }]);
  }

  protected removePair(id: string): void {
    this.pairs.update((pairs) => pairs.filter((pair) => pair.id !== id));
  }

  protected editPair(id: string, patch: Partial<ReplacementPair>): void {
    this.pairs.update((pairs) => pairs.map((pair) => (pair.id === id ? { ...pair, ...patch } : pair)));
  }

  protected async makePreview(): Promise<void> {
    const key = this.requestKey();
    this.loading.set(true);
    this.error.set(null);
    this.made.set(null);
    try {
      this.made.set({ key, data: await this.send(true, 'Failed to preview changes') });
    } catch (error) {
      this.error.set(getErrorMessage(error, 'An error occurred'));
    } finally {
      this.loading.set(false);
    }
  }

  protected async execute(shown: RenamePreviewResponse): Promise<void> {
    const answer = await this.dialogs.alert(
      `Are you sure you want to rename this character and update ${shown.summary.total} occurrences? This action cannot be undone.`,
      ['Execute', 'Cancel'],
    );
    if (answer !== 'Execute') return;

    this.executing.set(true);
    this.error.set(null);
    try {
      const { errors, summary } = await this.send(false, 'Failed to execute rename');
      if (errors && errors.length > 0) this.toasts.error(`Some replacements could not be made: ${errors.join(' ')}`);
      else this.toasts.success(`Successfully updated ${summary.total} occurrences!`);
      this.newName.set('');
      this.pairs.set([]);
      this.made.set(null);
      this.renamed.emit();
    } catch (error) {
      const message = getErrorMessage(error, 'An error occurred');
      this.error.set(message);
      this.toasts.error(message);
    } finally {
      this.executing.set(false);
    }
  }

  private send(dryRun: boolean, failure: string): Promise<RenamePreviewResponse> {
    return characterRequest<RenamePreviewResponse>(
      `/api/v1/characters/${this.characterId()}?action=rename`,
      { method: 'POST', body: { dryRun, ...this.request() } satisfies RenameRequestBody },
      failure,
    );
  }
}
