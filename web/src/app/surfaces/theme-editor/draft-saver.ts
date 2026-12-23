import { Injectable, inject, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { fetchThemeDraft, saveThemeDraft, type DraftDetail, type ThemeDraftSave } from '@/lib/ui/theme-editor/drafts-client';
import { CHANGED_ELSEWHERE, describeFailure, isStale, type OperationResult } from '@/lib/ui/theme-editor/operations';

import { ToastService } from '../../ui/toast.service';

const SAVE_DELAY_MS = 700;

type Pending = Omit<ThemeDraftSave, 'revision' | 'manifestRevision' | 'stylesRevision'>;

/**
 * The save queue for one draft: edits merge into one pending body, a timer
 * sends it, one PUT is in flight at a time, and each carries the newest
 * revision seen. A stale revision reads the draft again and hands it to the
 * editor. The port of `useDraftSaver` (`components/theme-editor/use-draft-saver.ts`)
 * with `reloadAfterConflict` (`assets/use-draft-operations.ts`).
 */
@Injectable()
export class DraftSaver {
  private readonly queryClient = inject(QueryClient);
  private readonly toast = inject(ToastService);

  private latest: DraftDetail | null = null;
  private pending: Pending = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private readonly savingState = signal(false);

  readonly saving = this.savingState.asReadonly();
  /** Takes the draft read again after a stale revision. The editor sets it. */
  onConflict: (fresh: DraftDetail) => void = () => {};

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
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send(false);
    }, SAVE_DELAY_MS);
  }

  /** Send what is waiting now; `keepalive` lets the request outlive the page. */
  flush(keepalive = false): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    return this.send(keepalive);
  }

  /** On a stale revision: read the draft again, take it as the newest, hand it to the editor, and say so. */
  async reloadAfterConflict(id: string): Promise<void> {
    try {
      const fresh = await fetchThemeDraft(id);
      this.adopt(fresh);
      this.onConflict(fresh);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'The draft changed elsewhere, and could not be fetched again.'));
    }
    this.toast.warning(CHANGED_ELSEWHERE);
  }

  private async send(keepalive: boolean): Promise<void> {
    if (this.inFlight) await this.inFlight;
    const body = { ...this.pending };
    this.pending = {};
    // A stylesheet removed since the edit was queued has nothing to save it to.
    if (body.css !== undefined && !this.latest?.styles) delete body.css;
    if (Object.keys(body).length === 0) return;
    const run = this.put(body, keepalive);
    this.inFlight = run;
    try {
      await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  private async put(body: Pending, keepalive: boolean): Promise<void> {
    const latest = this.current();
    this.savingState.set(true);
    try {
      const fresh = await saveThemeDraft(
        latest.id,
        { ...body, revision: latest.revision, manifestRevision: latest.manifestRevision, stylesRevision: latest.styles?.revision },
        { keepalive },
      );
      this.adopt(fresh);
    } catch (error) {
      if (error instanceof ApiFetchError && error.status === 409) {
        await this.reloadAfterConflict(latest.id);
      } else {
        this.toast.error(apiErrorMessage(error, 'The atelier could not save the draft.'));
      }
    } finally {
      this.savingState.set(false);
    }
  }
}

export interface RunOptions {
  /** Say a failure in a toast (the default); off when the caller shows it in place. */
  toast?: boolean;
}

/**
 * Running a manifest or file operation on the open draft. The port of
 * `useDraftOperationsState` (`components/theme-editor/assets/use-draft-operations.ts`).
 *
 * Every asset section changes the draft through one of the draft's named
 * operations (`?action=add-font`, `remove-file`, `set-manifest` …). Each
 * carries the manifest revision it was read at and returns the fresh draft.
 * `run` does the parts every caller shares, in order: flush the unsaved edits
 * (so they are not lost behind the operation), call with the newest manifest
 * revision, adopt the returned draft, and, on a stale revision, read the
 * draft again and say who else may have changed it.
 */
@Injectable()
export class DraftOperations {
  private readonly saver = inject(DraftSaver);
  private readonly toast = inject(ToastService);
  private readonly count = signal(0);

  /** Sends everything unsaved. The editor sets it, so the stylesheet's pending keystrokes go too. */
  flush: () => Promise<void> = () => this.saver.flush();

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
      await this.flush();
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
