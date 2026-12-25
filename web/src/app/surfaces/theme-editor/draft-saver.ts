import { DestroyRef, Injectable, inject, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { fetchThemeDraft, saveThemeDraft, type DraftDetail, type ThemeDraftSave } from '@/lib/ui/theme-editor/drafts-client';
import { toastIdFor } from '@/lib/ui/toast-store';
import { CHANGED_ELSEWHERE, describeFailure, isStale, type OperationResult } from '@/lib/ui/theme-editor/operations';

import { ToastService } from '../../ui/toast.service';

const SAVE_DELAY_MS = 700;
/** The first retry of a failed save, and the longest the wait grows to. */
const RETRY_DELAY_MS = 5_000;
const RETRY_DELAY_MAX_MS = 60_000;
/** The toast that says a save failed: shown once until one succeeds. */
const SAVE_TOAST = toastIdFor('atelier-save');

type Revision = 'revision' | 'manifestRevision' | 'stylesRevision';
type Pending = Omit<ThemeDraftSave, Revision>;

/** What is saved together, in the order it is sent, and the revision each part answers to. */
const PARTS: ReadonlyArray<{ fields: ReadonlyArray<keyof Pending>; revision: Revision }> = [
  { fields: ['name', 'description'], revision: 'manifestRevision' },
  { fields: ['tokens'], revision: 'revision' },
  { fields: ['css'], revision: 'stylesRevision' },
];

const pick = (body: Pending, fields: ReadonlyArray<keyof Pending>): Pending =>
  Object.fromEntries(fields.filter((field) => body[field] !== undefined).map((field) => [field, body[field]]));

/**
 * The save queue for one draft: edits merge into one pending body, a timer sends it,
 * one save is in flight at a time, and each part carries the newest revision seen. A
 * stale revision reads the draft again and hands it to the editor.
 *
 * A part whose save fails goes back in the queue, under whatever was edited since, and
 * is sent again: by itself after a pause that grows, with the next edit, or on
 * `flush()`. It keeps the revision it was first sent with, so a change made elsewhere
 * in the meantime is found out and not written over.
 */
@Injectable()
export class DraftSaver {
  private readonly queryClient = inject(QueryClient);
  private readonly toast = inject(ToastService);

  private latest: DraftDetail | null = null;
  private pending: Pending = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private retryDelay = RETRY_DELAY_MS;
  /** The revisions the parts now waiting on a retry were first sent with. */
  private readonly sentAt = new Map<Revision, string | undefined>();
  private gone = false;
  private readonly savingState = signal(false);
  private readonly failedState = signal(false);

  readonly saving = this.savingState.asReadonly();
  /** The last save failed, and what it held is still waiting. */
  readonly failed = this.failedState.asReadonly();
  /** Takes the draft read again after a stale revision. The editor sets it. */
  onConflict: (fresh: DraftDetail) => void = () => {};

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
  }

  /** A read of the draft arrived: a newer one (a realtime refresh, our own save) carries the newer revision. */
  see(detail: DraftDetail): void {
    const latest = this.latest;
    if (
      !latest ||
      detail.revision !== latest.revision ||
      detail.manifestRevision !== latest.manifestRevision ||
      detail.updatedAt !== latest.updatedAt
    ) {
      this.latest = detail;
    }
  }

  /** The newest draft seen: what an operation reads its manifest revision from. */
  current(): DraftDetail {
    if (!this.latest) throw new Error('DraftSaver is asked for a draft before it has seen one');
    return this.latest;
  }

  /** Take a draft a save or an operation returned as the newest, ahead of the render that shows it. */
  adopt(fresh: DraftDetail): void {
    this.latest = fresh;
    this.queryClient.setQueryData(queryKeys.themeDrafts.detail(fresh.id), fresh);
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list });
  }

  /** Save `part` after a pause, with whatever else is waiting. */
  queue(part: Pending): void {
    this.pending = { ...this.pending, ...part };
    this.sendAfter(SAVE_DELAY_MS);
  }

  /** The person put `field` back as the server has it: what waits to be saved of it is not wanted. */
  unqueue(field: keyof Pending): void {
    if (this.pending[field] === undefined) return;
    delete this.pending[field];
    if (Object.keys(this.pending).length > 0) return;
    this.cancelTimer();
    this.settled();
  }

  /**
   * Send what is waiting now; `keepalive` lets the request outlive the page.
   * Answers whether the server now holds everything edited: false when a save
   * failed (`failed()`), or met a change made elsewhere.
   */
  flush(keepalive = false): Promise<boolean> {
    this.cancelTimer();
    return this.send(keepalive);
  }

  /**
   * On a stale revision: read the draft again, take it as the newest, hand it to
   * the editor, and say so. False when it could not be read.
   */
  async reloadAfterConflict(id: string): Promise<boolean> {
    try {
      const fresh = await fetchThemeDraft(id);
      this.adopt(fresh);
      this.onConflict(fresh);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'The draft changed elsewhere, and could not be fetched again.'));
      return false;
    }
    this.toast.warning(CHANGED_ELSEWHERE);
    return true;
  }

  private sendAfter(ms: number): void {
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send(false);
    }, ms);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Nothing waits on a retry any more. */
  private settled(): void {
    this.sentAt.clear();
    this.retryDelay = RETRY_DELAY_MS;
    if (!this.failedState()) return;
    this.failedState.set(false);
    this.toast.dismiss(SAVE_TOAST);
  }

  private async send(keepalive: boolean): Promise<boolean> {
    let landed = true;
    while (this.inFlight) landed = await this.inFlight;
    const body = { ...this.pending };
    this.pending = {};
    // A stylesheet removed since the edit was queued has nothing to save it to.
    if (body.css !== undefined && !this.latest?.styles) delete body.css;
    if (Object.keys(body).length === 0) {
      this.settled();
      return landed;
    }
    const run = this.put(body, keepalive);
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  /** Save each part of `body` by itself, so one that fails holds back no other and is all that is sent again. */
  private async put(body: Pending, keepalive: boolean): Promise<boolean> {
    let kept: Pending = {};
    let failure: unknown = null;
    this.savingState.set(true);
    try {
      for (const { fields, revision } of PARTS) {
        const part = pick(body, fields);
        if (Object.keys(part).length === 0) continue;
        const latest = this.current();
        const revisions = { revision: latest.revision, manifestRevision: latest.manifestRevision, stylesRevision: latest.styles?.revision };
        const readAt = this.sentAt.has(revision) ? this.sentAt.get(revision) : revisions[revision];
        try {
          this.adopt(await saveThemeDraft(latest.id, { ...part, ...revisions, [revision]: readAt }, { keepalive }));
          this.sentAt.delete(revision);
        } catch (error) {
          if (error instanceof ApiFetchError && error.status === 409 && (await this.reloadAfterConflict(latest.id))) {
            // The editor holds the newer draft now, and none of what this save was for.
            this.settled();
            return false;
          }
          this.sentAt.set(revision, readAt);
          kept = { ...kept, ...part };
          failure ??= error;
        }
      }
    } finally {
      this.savingState.set(false);
    }
    if (failure === null) {
      this.settled();
      return true;
    }
    this.pending = { ...kept, ...this.pending };
    if (!this.failedState()) this.toast.error(apiErrorMessage(failure, 'The atelier could not save the draft.'), { id: SAVE_TOAST });
    this.failedState.set(true);
    if (!this.gone) {
      this.sendAfter(this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, RETRY_DELAY_MAX_MS);
    }
    return false;
  }
}

/** Said when something that reads the saved draft is asked for while edits cannot be saved. */
export const UNSAVED = 'Your latest changes have not been saved, so this must wait. They are kept, and will be sent again shortly.';

export interface RunOptions {
  /** Say a failure in a toast (the default); off when the caller shows it in place. */
  toast?: boolean;
}

/**
 * Running a manifest or file operation on the open draft.
 *
 * Every asset section changes the draft through one of the draft's named
 * operations (`?action=add-font`, `remove-file`, `set-manifest` …). Each
 * carries the manifest revision it was read at and returns the fresh draft.
 * `run` does the parts every caller shares, in order: flush the unsaved edits
 * (so they are not lost behind the operation) and go no further if that fails, call with the newest manifest
 * revision, adopt the returned draft, and, on a stale revision, read the
 * draft again and say who else may have changed it.
 */
@Injectable()
export class DraftOperations {
  private readonly saver = inject(DraftSaver);
  private readonly toast = inject(ToastService);
  private readonly count = signal(0);

  /** Sends everything unsaved, and answers as the saver's. The editor sets it, so the stylesheet's pending keystrokes go too. */
  flush: () => Promise<boolean> = () => this.saver.flush();

  /** An operation is under way. */
  busy(): boolean {
    return this.count() > 0;
  }

  async run<T extends { draft: DraftDetail }>(
    call: (manifestRevision: string, id: string) => Promise<T>,
    options?: RunOptions,
  ): Promise<OperationResult<T>> {
    this.count.update((n) => n + 1);
    try {
      if (!(await this.flush())) {
        // Met a change made elsewhere: the saver has read the draft again and said so.
        if (!this.saver.failed()) return { ok: false, message: CHANGED_ELSEWHERE, conflict: true };
        if (options?.toast ?? true) this.toast.error(UNSAVED);
        return { ok: false, message: UNSAVED };
      }
      const before = this.saver.current();
      try {
        const value = await call(before.manifestRevision, before.id);
        this.saver.adopt(value.draft);
        return { ok: true, value };
      } catch (error) {
        if (isStale(error)) {
          await this.saver.reloadAfterConflict(before.id);
          return { ok: false, message: CHANGED_ELSEWHERE, conflict: true };
        }
        const failure = describeFailure(error);
        if (options?.toast ?? true) {
          this.toast.error(failure.usedBy ? `${failure.message} — used by ${failure.usedBy.join(', ')}` : failure.message);
        }
        return failure;
      }
    } finally {
      this.count.update((n) => n - 1);
    }
  }
}
