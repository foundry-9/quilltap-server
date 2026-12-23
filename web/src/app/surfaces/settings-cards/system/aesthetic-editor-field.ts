import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';

import { MarkdownField } from '../../../ui/markdown-field';

/** Save without a button: see `autosave`. */
export interface AestheticAutosave {
  run: <T>(write: () => Promise<T>) => Promise<T | undefined>;
  /** How long typing must rest; 1.5 seconds unless given. */
  idleMs?: number;
}

/**
 * A Markdown file kept in a document store, edited in place: the instance's two
 * default aesthetics in Settings, a project's own (lane L17) and a character's
 * depiction guidelines (lane L11). The port of `AestheticEditorField`
 * (`components/settings/AestheticEditorField.tsx`).
 *
 * `url` answers GET with `{ content }` and takes PUT with the same; an empty
 * body deletes the file, which brings back whatever stood behind it. The file is
 * the truth and this is a view of it, so nothing is cached.
 *
 * With `autosave` there is no Save button: it saves after a pause in typing and
 * when focus leaves it, each write run through the caller's wrapper so the
 * page's own status reports it. The wrapper throws, or answers undefined, on
 * failure.
 *
 * @example
 * <qt-aesthetic-editor-field label="Default Image Aesthetic" url="/api/v1/system/image-aesthetics?kind=lantern" />
 */
@Component({
  selector: 'qt-aesthetic-editor-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownField],
  host: { class: 'block' },
  template: `
    <div class="space-y-2">
      <div>
        <div class="qt-label">{{ label() }}</div>
        @if (description()) {
          <p class="qt-text-small qt-text-muted">{{ description() }}</p>
        }
      </div>

      @if (disabledHint(); as hint) {
        <p class="qt-text-small qt-text-warning">{{ hint }}</p>
      } @else if (loading()) {
        <div class="qt-text-secondary qt-text-small py-4">Loading…</div>
      } @else {
        <qt-markdown-field
          minHeight="8rem"
          [ariaLabel]="label()"
          [value]="content()"
          (changed)="edit($event)"
          (focusout)="leave($event)"
        />
        @if (autosave()) {
          @if (error(); as message) {
            <p class="qt-text-small qt-text-destructive" role="alert">{{ message }}</p>
          }
        } @else {
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="qt-button qt-button-primary qt-button-sm"
              [disabled]="saving() || !dirty()"
              (click)="save()"
            >
              {{ saving() ? 'Saving…' : 'Save' }}
            </button>
            @if (saved() && !dirty()) {
              <span class="qt-text-small qt-text-success">Saved</span>
            }
            @if (error(); as message) {
              <span class="qt-text-small qt-text-destructive">{{ message }}</span>
            }
          </div>
        }
      }
    </div>
  `,
})
export class AestheticEditorField {
  readonly label = input.required<string>();
  readonly description = input('');
  /** GET answers `{ content }`; PUT takes it, unless `saveUrl` is given. */
  readonly url = input.required<string>();
  readonly saveUrl = input<string>();
  /** Shown in place of the editor, which is then not loaded. */
  readonly disabledHint = input<string>();
  readonly autosave = input<AestheticAutosave>();

  protected readonly content = signal('');
  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly saved = signal(false);
  protected readonly dirty = signal(false);
  protected readonly error = signal<string | null>(null);
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    effect((onCleanup) => {
      const url = this.url();
      if (this.disabledHint()) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      untracked(() => void this.load(url, controller.signal));
    });
    // Leaving the page with an edit still waiting sends it.
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.idle);
      if (this.autosave() && this.dirty()) void this.put(this.content()).catch(() => undefined);
    });
  }

  private async load(url: string, signal: AbortSignal): Promise<void> {
    try {
      const answer = await apiFetch<{ content?: unknown }>(url, { signal });
      if (signal.aborted) return;
      this.content.set(typeof answer?.content === 'string' ? answer.content : '');
      this.error.set(null);
    } catch (error) {
      if (signal.aborted) return;
      this.error.set(
        error instanceof ApiFetchError ? `Failed to load (${error.status})` : getErrorMessage(error, 'Failed to load'),
      );
    }
    this.loading.set(false);
  }

  protected edit(markdown: string): void {
    this.content.set(markdown);
    this.dirty.set(true);
    this.saved.set(false);
    const autosave = this.autosave();
    if (!autosave) return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.save(), autosave.idleMs ?? 1500);
  }

  protected leave(event: FocusEvent): void {
    const field = event.currentTarget as HTMLElement;
    if (this.autosave() && this.dirty() && !field.contains(event.relatedTarget as Node | null)) void this.save();
  }

  protected async save(): Promise<void> {
    clearTimeout(this.idle);
    const body = this.content();
    const autosave = this.autosave();
    this.saving.set(true);
    this.error.set(null);
    try {
      const kept = autosave ? await autosave.run(() => this.put(body)) : await this.put(body);
      if (!kept) throw new Error('Failed to save');
      if (this.content() === body) this.dirty.set(false);
      this.saved.set(true);
    } catch (error) {
      this.error.set(getErrorMessage(error, 'Failed to save'));
    } finally {
      this.saving.set(false);
    }
  }

  private async put(content: string): Promise<true> {
    try {
      await apiFetch(this.saveUrl() ?? this.url(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      return true;
    } catch (error) {
      if (!(error instanceof ApiFetchError)) throw error;
      throw new Error(errorSentence(error.info) ?? `Failed to save (${error.status})`);
    }
  }
}
