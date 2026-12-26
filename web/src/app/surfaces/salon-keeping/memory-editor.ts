import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import type { MemoryWithTagDetails } from '@/lib/api/contract/responses/memories';
import { fetchJson } from '@/lib/fetch-helpers';
import { withoutOriginKeywords } from '@/lib/memory/origin-keywords';
import { importanceBand } from '@/lib/memory/scoring/importance';

import { FormActions } from '../../ui/form-actions';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';

interface MemoryForm {
  summary: string;
  content: string;
  keywords: string;
  importance: number;
  keystone: boolean;
}

const BAND_LABELS = { high: 'High', medium: 'Medium', low: 'Low' } as const;

const wordsOf = (keywords: string): string[] => keywords.split(',').map((word) => word.trim()).filter(Boolean);

/** The form as the server takes it. */
function fieldsOf({ keywords, ...rest }: MemoryForm) {
  return { ...rest, keywords: wordsOf(keywords) };
}

/**
 * What was changed since the editor opened, and what the memory said there
 * then; null when nothing was. A field left alone is not sent, because the
 * memory may have been changed elsewhere meanwhile. A field changed in both
 * places the server refuses, going by `loaded` (#1095).
 */
function correctionOf(memory: MemoryWithTagDetails, form: MemoryForm) {
  const now = fieldsOf(form);
  const then = fieldsOf(formOf(memory));
  const changed = (Object.keys(now) as Array<keyof typeof now>).filter((field) => JSON.stringify(now[field]) !== JSON.stringify(then[field]));
  if (!changed.length) return null;
  // The memory's own list, not the form's: a stored keyword may hold a comma.
  const stored = { ...then, keywords: memory.keywords ?? [] };
  const only = (fields: typeof now) => Object.fromEntries(changed.map((field) => [field, fields[field]]));
  return { ...only(now), loaded: only(stored) };
}

/** The markers of origin stay out of the box; the server keeps the memory's own on every save. */
function formOf(memory: MemoryWithTagDetails | null): MemoryForm {
  return {
    summary: memory?.summary ?? '',
    content: memory?.content ?? '',
    keywords: withoutOriginKeywords(memory?.keywords).join(', '),
    importance: memory?.importance ?? 0.5,
    keystone: memory?.keystone ?? false,
  };
}

/**
 * Writes a memory by hand, or corrects one. Mount it with `@if`. It asks before
 * Escape or the close button drops what was written.
 */
@Component({
  selector: 'qt-memory-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormActions, MarkdownField, Modal],
  host: { class: 'contents' },
  template: `
    @let draft = form();
    <qt-modal
      [title]="memory() ? 'Edit Memory' : 'Add Memory'"
      maxWidth="2xl"
      [showCloseButton]="true"
      [busy]="saving()"
      [dirty]="dirty()"
      [closeOnClickOutside]="false"
      (closed)="closed.emit()"
    >
      <form class="space-y-4" (submit)="$event.preventDefault(); save()">
        <div>
          <label for="memory-summary" class="block qt-text-label mb-1">Summary *</label>
          <input
            #summary
            type="text"
            id="memory-summary"
            class="qt-input"
            required
            placeholder="Brief summary of this memory"
            [value]="draft.summary"
            (input)="edit({ summary: summary.value })"
          />
          <p class="mt-1 qt-text-xs">A short description that will be shown in lists and used for context injection.</p>
        </div>

        <div>
          <span class="block qt-text-label mb-1">Full Content *</span>
          <p class="mb-2 qt-text-xs">The full details of what this character should remember.</p>
          <qt-markdown-field ariaLabel="Memory content" minHeight="10rem" [value]="draft.content" (changed)="edit({ content: $event })" />
        </div>

        <div>
          <label for="memory-keywords" class="block qt-text-label mb-1">Keywords</label>
          <input
            #keywords
            type="text"
            id="memory-keywords"
            class="qt-input"
            placeholder="keyword1, keyword2, keyword3"
            [value]="draft.keywords"
            (input)="edit({ keywords: keywords.value })"
          />
          <p class="mt-1 qt-text-xs">Comma-separated keywords for text-based search.</p>
        </div>

        <div>
          <label for="memory-importance" class="block qt-text-label mb-1">Importance: {{ band() }} ({{ percent() }}%)</label>
          <input
            #importance
            type="range"
            id="memory-importance"
            min="0"
            max="1"
            step="0.1"
            class="qt-range w-full"
            [value]="draft.importance"
            (input)="edit({ importance: +importance.value })"
          />
          <div class="flex justify-between qt-text-xs mt-1"><span>Low</span><span>Medium</span><span>High</span></div>
          <p class="mt-1 qt-text-xs">Higher importance memories are prioritized when building context.</p>
        </div>

        <div>
          <label class="flex items-start gap-2 cursor-pointer">
            <input #keystone type="checkbox" class="qt-checkbox mt-0.5" [checked]="draft.keystone" (change)="edit({ keystone: keystone.checked })" />
            <span>
              <span class="block qt-text-label">Keystone — always remembered</span>
              <span class="block qt-text-xs">A standing fact, set in stone until you yourself chip it out. Whenever its subject is in the room, in the character's own circle, or is the character themself, it is recalled in full, and no tidying of the Book will ever fold, digest or shelve it. Five to a subject, at most.</span>
            </span>
          </label>
        </div>

        @if (error(); as reason) {
          <div class="rounded-md qt-bg-destructive/10 p-3"><p class="text-sm qt-text-destructive">{{ reason }}</p></div>
        }

        <div class="pt-4">
          <qt-form-actions
            [submitLabel]="memory() ? 'Save Changes' : 'Create Memory'"
            [loading]="saving()"
            (cancelled)="closed.emit()"
            (submitted)="save()"
          />
        </div>
      </form>
    </qt-modal>
  `,
})
export class MemoryEditor {
  readonly characterId = input.required<string>();
  /** The memory to correct; none makes a new one. */
  readonly memory = input<MemoryWithTagDetails | null>(null);

  readonly closed = output<void>();
  readonly saved = output<void>();
  /** The memory was changed elsewhere, and this correction refused; what is shown of it is out of date. */
  readonly outdated = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly opened = computed(() => formOf(this.memory()));
  protected readonly form = linkedSignal(() => this.opened());
  protected readonly dirty = computed(() => JSON.stringify(this.form()) !== JSON.stringify(this.opened()));
  protected readonly band = computed(() => BAND_LABELS[importanceBand(this.form().importance)]);
  protected readonly percent = computed(() => Math.round(this.form().importance * 100));
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);

  protected edit(patch: Partial<MemoryForm>): void {
    this.form.update((form) => ({ ...form, ...patch }));
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    const memory = this.memory();
    const fields = memory ? correctionOf(memory, this.form()) : fieldsOf(this.form());
    if (!fields) {
      this.closed.emit();
      return;
    }
    this.saving.set(true);
    this.error.set(null);
    const result = await fetchJson<{ warning?: string }>(memory ? `/api/v1/memories/${memory.id}` : '/api/v1/memories', {
      method: memory ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characterId: this.characterId(), ...fields }),
    });
    this.saving.set(false);
    if (!result.ok) {
      console.error('Failed to save memory', { status: result.status, error: result.error });
      this.error.set(result.error || 'Failed to save memory');
      if (result.status === 409) this.outdated.emit();
      return;
    }
    // A new memory folded into one already there comes back as 200, not 201.
    const merged = !memory && result.status === 200;
    this.toasts.success(
      memory ? 'Memory updated' : merged ? 'Already on file — the existing memory has been reinforced instead' : 'Memory created',
    );
    // Saved, but something asked for did not take (a refused keystone mark).
    if (result.data?.warning) this.toasts.warning(result.data.warning);
    this.saved.emit();
  }
}
