import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { resolveComposerHasContent, resolveComposerSubmitText } from '@/lib/ui/salon/composer-source-mode';
import type { AttachedFile, PendingToolResult } from '@/lib/ui/salon/types';
import { clientUuid } from '@/lib/utils/client-uuid';

import type { RichEditor } from '../../editor/rich-editor';
import { browserStorage } from '../../ui/persistent-state';
import { ToastService } from '../../ui/toast.service';
import type { Submission } from './turn-streams';

/** Slow, since it writes the whole text out. */
const DRAFT_DEBOUNCE_MS = 800;

/** A file the server already has under this name, or with these bytes. */
export interface FileConflict {
  conflictType: 'filename' | 'content' | 'both';
  existingFile: { id: string; filename: string; size: number; createdAt: string; sha256: string };
  newFile: { filename: string; size: number; sha256: string };
}

export type FileConflictResolution = 'replace' | 'keepBoth' | 'skip';

/** What the person said to do about a {@link FileConflict}. */
interface UploadResolution {
  resolution: FileConflictResolution;
  conflict: FileConflict;
}

/** A file on its way up, as the composer shows it. */
export interface PendingUpload {
  key: string;
  filename: string;
  /** The question this upload is the answer to; null for a file sent for the first time. */
  answers: FileConflict | null;
}

type UploadAnswer =
  | { file: AttachedFile & { url: string } }
  | ({ duplicate: true } & FileConflict)
  | { error: string };

/**
 * What the composer holds: the words, the attachments, the tool results waiting
 * to go with them, and the saved draft.
 *
 * **The editor owns the live words.** Nothing here changes as a person types
 * but {@link hasContent}, with the first letter and the last, so a keystroke
 * redraws nothing. It waits for no timer: a click on Send in the 100 ms after
 * the first letters would fall on a dimmed button. The words are read from the
 * editor when they are sent or saved. In source view the text area owns them
 * ({@link sourceText}).
 *
 * **The words outlive the composer.** The composer is taken away while the
 * chat stays open when the operator's last seat is released (#671). This
 * service belongs to the chat's view, not to the composer, and keeps the editor
 * it was handed by the composer's `changed` handler: an editor that is gone
 * still answers `getMarkdown()` with what was written, where a `viewChild` of
 * it is already undefined. {@link composerGone} saves the draft from it and
 * keeps the words for the composer that comes back.
 */
@Injectable()
export class ComposerState {
  private readonly toasts = inject(ToastService);
  private readonly storage = browserStorage();
  private chatId = '';

  /** The words an editor starts with: a draft, a line taken back, or nothing. */
  readonly seed = signal('');
  readonly showSource = signal(false);
  readonly sourceText = signal('');
  private readonly editorHasContent = signal(false);
  /** Whether there are words to send. */
  readonly hasContent = computed(() =>
    resolveComposerHasContent(this.showSource(), this.sourceText(), this.editorHasContent()),
  );

  readonly attachedFiles = signal<AttachedFile[]>([]);
  readonly pendingToolResults = signal<PendingToolResult[]>([]);
  /**
   * The next line is posted as established fact (Deus Ex Machina). It goes with
   * the words: {@link clear} stands it down as they leave, and {@link restore}
   * arms it again for a fact that comes back. Never kept with the draft: a
   * reload stands it down.
   */
  readonly factArmed = signal(false);
  /** Uploads on their way: chosen, pasted, or sent again with an answer. Several may overlap. */
  private readonly pending = signal<readonly PendingUpload[]>([]);
  readonly pendingUploads = this.pending.asReadonly();
  /** What ends each upload in {@link pendingUploads}, by its key. */
  private readonly uploadControllers = new Map<string, AbortController>();
  /** Something is still on its way up. A send waits for it, or it would join the next line (#880). */
  readonly uploading = computed(() => this.pending().length > 0);
  /** A file the server will not take without being told what to do with the one it has. */
  readonly conflict = signal<FileConflict | null>(null);
  readonly resolvingConflict = signal(false);
  private conflictFile: File | null = null;

  private editor: RichEditor | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.composerGone());
  }

  /** Ties the composer to its chat and brings back the saved draft. Called once. */
  connect(chatId: string): void {
    this.chatId = chatId;
    try {
      const draft = this.storage?.getItem(this.draftKey);
      if (draft) this.setText(draft);
    } catch {
      // The draft cannot be read: the composer starts empty.
    }
  }

  private get draftKey(): string {
    return `quilltap-draft-${this.chatId}`;
  }

  // --- the words ------------------------------------------------------------------

  /** The editor was made, or was edited (`hasContent` given). Its reference is kept from here on. */
  editorIs(editor: RichEditor): void {
    this.editor = editor;
  }

  edited(editor: RichEditor, hasContent: boolean): void {
    this.editor = editor;
    this.editorHasContent.set(hasContent);
    this.scheduleDraft();
  }

  /** The source text area was edited. */
  sourceEdited(text: string): void {
    this.sourceText.set(text);
    this.scheduleDraft();
  }

  /** The words as they stand, from whichever surface the person is writing in. */
  text(): string {
    return resolveComposerSubmitText(
      this.showSource(),
      this.showSource() ? this.sourceText() : this.seed(),
      this.editor?.getMarkdown(),
    );
  }

  /** Replace the words from outside: a draft, a line taken back, a send clearing them. */
  setText(text: string): void {
    this.seed.set(text);
    this.sourceText.set(text);
    this.editorHasContent.set(!!text.trim());
    this.editor?.setMarkdown(text);
  }

  /** Move the words between the editor and the source text area. */
  toggleSource(): void {
    const text = this.text();
    if (this.showSource()) {
      this.showSource.set(false);
      this.setText(text);
    } else {
      this.sourceText.set(text);
      this.showSource.set(true);
    }
  }

  focus(options?: FocusOptions): void {
    this.editor?.focus(options);
  }

  scrollIntoView(options?: ScrollIntoViewOptions): void {
    this.editor?.scrollIntoView(options);
  }

  /** The composer has been taken away: keep the words, and save the draft now if it was waiting to be. */
  composerGone(): void {
    if (!this.editor) return;
    const text = this.text();
    if (this.draftTimer !== null) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
      this.saveDraft(text);
    }
    this.editor = null;
    this.seed.set(text);
    this.editorHasContent.set(!!text.trim());
  }

  private scheduleDraft(): void {
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null;
      this.saveDraft(this.text());
    }, DRAFT_DEBOUNCE_MS);
  }

  private saveDraft(text: string): void {
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    try {
      if (text.trim()) this.storage?.setItem(this.draftKey, text);
      else this.storage?.removeItem(this.draftKey);
    } catch {
      // A full or blocked store: the words are still in the composer.
    }
  }

  // --- sending ----------------------------------------------------------------------

  /** Empty for the line that is on its way. */
  clear(): void {
    this.setText('');
    this.saveDraft('');
    this.attachedFiles.set([]);
    this.pendingToolResults.set([]);
    this.factArmed.set(false);
  }

  /**
   * Put back what a failed send never saved. Words already in the composer
   * stay, below the ones that come back. Says whether anything went back.
   */
  restore({ text, attachedFiles, pendingToolResults, establishedFact }: Partial<Submission>): boolean {
    let restored = false;
    if (text?.trim()) {
      this.returnText(text);
      if (establishedFact) this.factArmed.set(true);
      restored = true;
    }
    if (attachedFiles?.length) {
      this.addAttachments(attachedFiles);
      restored = true;
    }
    if (pendingToolResults?.length) {
      this.pendingToolResults.update((waiting) => [...pendingToolResults, ...waiting]);
      restored = true;
    }
    return restored;
  }

  /** Take words back into the composer, above any already there, and save them as the draft. */
  returnText(text: string): void {
    const waiting = this.text();
    const whole = waiting.trim() ? `${text}\n\n${waiting}` : text;
    this.setText(whole);
    this.saveDraft(whole);
  }

  addPendingToolResult(result: Omit<PendingToolResult, 'id' | 'createdAt'>): void {
    this.pendingToolResults.update((all) => [...all, { ...result, id: clientUuid(), createdAt: new Date().toISOString() }]);
  }

  removePendingToolResult(id: string): void {
    this.pendingToolResults.update((all) => all.filter((result) => result.id !== id));
  }

  // --- attachments --------------------------------------------------------------------

  addAttachments(files: AttachedFile[]): void {
    this.attachedFiles.update((all) => [...all, ...files.filter((file) => !all.some((have) => have.id === file.id))]);
  }

  removeAttachment(id: string): void {
    this.attachedFiles.update((all) => all.filter((file) => file.id !== id));
  }

  /** Upload the file chosen in the picker. */
  async attachChosen(file: File): Promise<void> {
    try {
      if (await this.upload(file)) this.toasts.success('File attached');
    } catch (err) {
      console.error('Error uploading file:', { error: getErrorMessage(err) });
      this.toasts.error(getErrorMessage(err, 'Failed to upload file'));
    }
  }

  async attachPasted(file: File): Promise<void> {
    try {
      if (await this.upload(file)) this.toasts.success('Image pasted and attached');
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to upload pasted image'));
    }
  }

  async resolveConflict(resolution: FileConflictResolution): Promise<void> {
    const file = this.conflictFile;
    const conflict = this.conflict();
    if (!file || !conflict) return;
    this.resolvingConflict.set(true);
    try {
      if (await this.upload(file, { resolution, conflict })) {
        this.toasts.success(
          resolution === 'skip'
            ? 'Upload skipped'
            : resolution === 'keepBoth'
              ? 'File attached with new name'
              : 'File replaced',
        );
      }
      // Not a question another upload has asked meanwhile.
      if (this.conflict() === conflict) this.cancelConflict();
    } catch (err) {
      console.error('[FileAttachments] Error resolving conflict:', { error: getErrorMessage(err) });
      this.toasts.error(getErrorMessage(err, 'Failed to resolve conflict'));
    } finally {
      this.resolvingConflict.set(false);
    }
  }

  /** Close the question, and give up its answer if that is already on its way. */
  cancelConflict(): void {
    const conflict = this.conflict();
    const answer = conflict && this.pending().find((upload) => upload.answers === conflict);
    this.conflict.set(null);
    this.conflictFile = null;
    if (answer) this.cancelUpload(answer.key);
  }

  /**
   * Give up an upload that has not finished (#1026). It stops counting at once,
   * whatever the connection does, and nothing it still brings is attached.
   *
   * A file the server had already taken stays stored, as one does whose chip is
   * removed. It is not deleted from here: the server may have answered with a
   * file it already had, which other chats use.
   */
  cancelUpload(key: string): void {
    const controller = this.uploadControllers.get(key);
    this.settled(key);
    controller?.abort();
  }

  private settled(key: string): void {
    this.uploadControllers.delete(key);
    this.pending.update((all) => all.filter((upload) => upload.key !== key));
  }

  /**
   * Upload a file and attach it. False when the server asks about a file it
   * already has, or when the upload was cancelled, which is no error. Every
   * upload comes through here, and is counted while it runs. It has no time
   * limit: a slow one that still moves may finish.
   */
  private async upload(file: File, answer?: UploadResolution): Promise<boolean> {
    const key = clientUuid();
    const controller = new AbortController();
    const { signal } = controller;
    this.uploadControllers.set(key, controller);
    this.pending.update((all) => [
      ...all,
      { key, filename: file.name || 'pasted image', answers: answer?.conflict ?? null },
    ]);
    // A cancel settles this at once, whether or not the request ever does.
    const cancelled = new Promise<false>((settle) => signal.addEventListener('abort', () => settle(false), { once: true }));
    try {
      return await Promise.race([cancelled, this.uploadAndAttach(file, signal, answer)]);
    } finally {
      this.settled(key);
    }
  }

  private async uploadAndAttach(file: File, signal: AbortSignal, answer?: UploadResolution): Promise<boolean> {
    const form = new FormData();
    form.append('file', file);
    if (answer) {
      form.append('resolution', answer.resolution);
      form.append('conflictingFileId', answer.conflict.existingFile.id);
    }
    const res = await fetch(`/api/v1/chats/${this.chatId}/files`, { method: 'POST', body: form, signal });
    const data = (await res.json().catch(() => {
      throw new Error('Failed to upload file');
    })) as UploadAnswer;
    // The answer to a cancelled upload can still arrive: it asks nothing and attaches nothing.
    if (signal.aborted) return false;
    if ('duplicate' in data && data.duplicate) {
      this.conflictFile = file;
      this.conflict.set({ conflictType: data.conflictType, existingFile: data.existingFile, newFile: data.newFile });
      return false;
    }
    if ('error' in data) throw new Error(errorSentence(data) ?? data.error);
    if (!res.ok || !('file' in data)) throw new Error('Failed to upload file');
    const { id, filename, filepath, mimeType, url } = data.file;
    this.addAttachments([{ id, filename, filepath, mimeType, url }]);
    return true;
  }
}
