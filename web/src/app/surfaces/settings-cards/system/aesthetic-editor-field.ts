import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import { keepaliveFits } from '@/lib/ui/document-mode/document-saver';

import { ErrorAlert } from '../../../ui/error-alert';
import { MarkdownField } from '../../../ui/markdown-field';

/** Save without a button: see `autosave`. */
export interface AestheticAutosave {
  run: <T>(write: () => Promise<T>) => Promise<T | undefined>;
  /** How long typing must rest; 1.5 seconds unless given. */
  idleMs?: number;
}

/** A write on its way: the file, the request body, and whether it outlives the browser page. */
interface Sending {
  saveTo: string;
  body: string;
  keepalive: boolean;
}

/**
 * A Markdown file kept in a document store, edited in place: the instance's two
 * default aesthetics in Settings, a project's own (lane L17) and a character's
 * depiction guidelines (lane L11).
 *
 * `url` answers GET with `{ content }` and takes PUT with the same; an empty
 * body deletes the file, which brings back whatever stood behind it. The file is
 * the truth and this is a view of it, so nothing is cached.
 *
 * The editor is drawn only over text that was read. A read that fails shows its
 * error and a Retry in the editor's place, and until one succeeds nothing can be
 * written: an empty box there would save over words nobody saw. A file that does
 * not exist answers empty content, which is a success.
 *
 * With `autosave` there is no Save button: it saves after a pause in typing,
 * when focus leaves it, when the field closes or turns to another file, and
 * (with `keepalive`) when the browser page is hidden or closed. Each write is
 * run through the caller's wrapper so the page's own status reports it. The
 * wrapper throws, or answers undefined, on failure; it must report a failure
 * somewhere that outlives this field, which may be gone by then.
 *
 * @example
 * <qt-aesthetic-editor-field label="Default Image Aesthetic" url="/api/v1/system/image-aesthetics?kind=lantern" />
 */
@Component({
  selector: 'qt-aesthetic-editor-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert, MarkdownField],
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
      } @else if (loadFailure(); as message) {
        <qt-error-alert [message]="message" retryable (retried)="retry()" />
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
  /** Why the last save failed. */
  protected readonly error = signal<string | null>(null);
  /** Why the text could not be read; the editor is not drawn while it is set. */
  protected readonly loadFailure = signal<string | null>(null);
  private readonly attempt = signal(0);
  /** The file whose text was read and is being edited; null until a read succeeds. Each read makes a new one. */
  private opened: { saveTo: string } | null = null;
  private idle: ReturnType<typeof setTimeout> | undefined;
  /** The latest autosave still on its way. */
  private sending: Sending | null = null;

  constructor() {
    effect((onCleanup) => {
      const url = this.url();
      const hinted = this.disabledHint();
      this.attempt();
      untracked(() => this.close());
      if (hinted) return;
      const controller = new AbortController();
      onCleanup(() => controller.abort());
      untracked(() => void this.load(url, controller.signal));
    });
    // A browser page being closed or reloaded runs no destroy hooks.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') this.sendOnHide();
    };
    const onPageHide = () => this.sendOnHide();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    // Leaving the page with an edit still waiting sends it.
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      this.close();
    });
  }

  /** Let go of the open file, sending an autosaved edit still waiting to the file it was made in. */
  private close(): void {
    clearTimeout(this.idle);
    const file = this.opened;
    this.opened = null;
    const autosave = this.autosave();
    if (!file || !autosave || !this.dirty()) return;
    // The runner has reported a failure; a rethrow has nobody left to tell.
    void this.autosend(autosave, this.request(file.saveTo, false))?.catch(() => undefined);
  }

  /** The browser page is going, or may be: an autosaved edit still waiting is sent so that it outlives the page. */
  private sendOnHide(): void {
    if (this.autosave() && this.opened && this.dirty()) void this.save(true);
  }

  private async load(url: string, signal: AbortSignal): Promise<void> {
    this.loading.set(true);
    this.loadFailure.set(null);
    this.error.set(null);
    this.saving.set(false);
    this.saved.set(false);
    this.dirty.set(false);
    try {
      const answer = await apiFetch<{ content?: unknown }>(url, { signal });
      if (signal.aborted) return;
      this.content.set(typeof answer?.content === 'string' ? answer.content : '');
      this.opened = { saveTo: this.saveUrl() ?? url };
    } catch (error) {
      if (signal.aborted) return;
      this.loadFailure.set(
        error instanceof ApiFetchError ? `Failed to load (${error.status})` : getErrorMessage(error, 'Failed to load'),
      );
    }
    this.loading.set(false);
  }

  protected retry(): void {
    this.attempt.update((n) => n + 1);
  }

  protected edit(markdown: string): void {
    if (!this.opened) return;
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

  protected async save(keepalive = false): Promise<void> {
    clearTimeout(this.idle);
    const file = this.opened;
    if (!file) return;
    const content = this.content();
    const autosave = this.autosave();
    const request = this.request(file.saveTo, keepalive);
    const write = autosave ? this.autosend(autosave, request) : this.put(request);
    // The same words are already on their way, and that save settles the field.
    if (!write) return;
    this.saving.set(true);
    this.error.set(null);
    try {
      if (!(await write)) throw new Error('Failed to save');
      // Another file was opened meanwhile: its state is not this save's to set.
      if (this.opened !== file) return;
      if (this.content() === content) {
        this.dirty.set(false);
        this.error.set(null);
      }
      this.saved.set(true);
    } catch (error) {
      // Not dirty: a second sending of the same words was kept.
      if (this.opened === file && this.dirty()) this.error.set(getErrorMessage(error, 'Failed to save'));
    } finally {
      if (this.opened === file) this.saving.set(false);
    }
  }

  /** The write that would keep the current words. A body too large for `keepalive` goes as an ordinary request. */
  private request(saveTo: string, keepalive: boolean): Sending {
    const body = JSON.stringify({ content: this.content() });
    return { saveTo, body, keepalive: keepalive && keepaliveFits(body) };
  }

  /**
   * Send through the runner, or answer null when the latest save on its way
   * already carries the same words to the same file. An ordinary one does not
   * stand in for a `keepalive` one: closing the browser page cancels it.
   */
  private autosend(autosave: AestheticAutosave, request: Sending): Promise<true | undefined> | null {
    const sending = this.sending;
    if (sending?.saveTo === request.saveTo && sending.body === request.body && (sending.keepalive || !request.keepalive)) {
      return null;
    }
    this.sending = request;
    return autosave
      .run(() => this.put(request))
      .finally(() => {
        if (this.sending === request) this.sending = null;
      });
  }

  private async put({ saveTo, body, keepalive }: Sending): Promise<true> {
    try {
      await apiFetch(saveTo, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body,
        ...(keepalive && { keepalive }),
      });
      return true;
    } catch (error) {
      if (!(error instanceof ApiFetchError)) throw error;
      throw new Error(errorSentence(error.info) ?? `Failed to save (${error.status})`);
    }
  }
}
