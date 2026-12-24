import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { QueryClient, injectMutation } from '@tanstack/angular-query';

import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { GlobalReplaceStatus } from '@/lib/search-replace/run-lock';
import { REPLACE_TARGET_IDS, type ReplaceTargetId } from '@/lib/search-replace/targets';
import type {
  GlobalReplacePreview,
  GlobalReplaceProgressEvent,
  GlobalReplaceRequest,
  GlobalReplaceResult,
  TargetPreview,
} from '@/lib/search-replace/types';
import {
  ALL_CHECKED,
  ALREADY_RUNNING_NOTICE,
  IDLE_PROGRESS,
  NOTHING_TO_STOP,
  PARTIAL_RUN_WARNING,
  REATTACH_POLL_MS,
  REWRITTEN_NAMESPACES,
  STOP_FAILED,
  summarizeChecked,
  type RunProgress,
} from '@/lib/ui/search-replace/global-replace';
import { readReplaceProgress } from '@/lib/ui/search-replace/progress-stream';
import { clientUuid } from '@/lib/utils/client-uuid';

import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';

const STATUS_URL = '/api/v1/search-replace?action=global-status';

/** The watcher of a run this page did not start. */
interface Attachment {
  controller: AbortController;
  pollTimer: ReturnType<typeof setTimeout> | null;
}

/**
 * State and actions of the Library's global Search & Replace page. The page
 * provides one; its cards inject it.
 *
 * One preview (searched across every class) is kept until an input that
 * describes it changes; the class checkboxes only choose which classes the
 * replace will touch, so they never make it stale. A replace runs as a
 * blocking POST with live progress read from a side channel.
 *
 * The run belongs to the server, not the tab (#441): when the page opens it
 * asks what is running and, if a replace is, re-attaches to its progress and
 * waits for its result; either way it can ask the run to stop before its next
 * record.
 */
@Injectable()
export class GlobalSearchReplace {
  private readonly queryClient = inject(QueryClient);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);

  private readonly searchTextState = signal('');
  private readonly replaceTextState = signal('');
  private readonly caseSensitiveState = signal(true);
  private readonly wholeWordState = signal(true);
  private readonly checkedState = signal<ReadonlySet<ReplaceTargetId>>(ALL_CHECKED);
  readonly searchText = this.searchTextState.asReadonly();
  readonly replaceText = this.replaceTextState.asReadonly();
  readonly caseSensitive = this.caseSensitiveState.asReadonly();
  readonly wholeWord = this.wholeWordState.asReadonly();
  readonly checked = this.checkedState.asReadonly();

  // The preview remembers the inputs it describes; a mismatch means stale.
  private readonly previewed = signal<{ preview: GlobalReplacePreview; key: string } | null>(null);
  // A search in flight, or its failure, belongs to the inputs it was made for.
  private readonly searchingKey = signal<string | null>(null);
  private readonly failedSearch = signal<{ key: string; message: string } | null>(null);

  private readonly runningState = signal(false);
  private readonly stoppingState = signal(false);
  private readonly reattachedState = signal(false);
  private readonly progressState = signal<RunProgress>(IDLE_PROGRESS);
  private readonly resultState = signal<GlobalReplaceResult | null>(null);
  private readonly runErrorState = signal<string | null>(null);
  readonly running = this.runningState.asReadonly();
  /** A stop has been asked for and the run has not yet ended. */
  readonly stopping = this.stoppingState.asReadonly();
  /** Watching a run this page did not start. */
  readonly reattached = this.reattachedState.asReadonly();
  readonly progress = this.progressState.asReadonly();
  readonly result = this.resultState.asReadonly();
  readonly runError = this.runErrorState.asReadonly();

  private readonly inputKey = computed(() =>
    JSON.stringify([this.searchText(), this.replaceText(), this.caseSensitive(), this.wholeWord()]),
  );

  readonly searching = computed(() => this.searchingKey() === this.inputKey());
  readonly searchError = computed(() => {
    const failed = this.failedSearch();
    return failed && failed.key === this.inputKey() ? failed.message : null;
  });
  readonly preview = computed(() => {
    const previewed = this.previewed();
    return previewed && previewed.key === this.inputKey() ? previewed.preview : null;
  });
  readonly previewById = computed(
    () => new Map<ReplaceTargetId, TargetPreview>((this.preview()?.targets ?? []).map((target) => [target.id, target])),
  );
  readonly summary = computed(() => summarizeChecked(this.preview(), this.checked()));

  readonly canSearch = computed(
    () => !this.running() && !this.searching() && this.searchText().trim().length > 0 && this.searchText() !== this.replaceText(),
  );
  readonly canReplace = computed(
    () => !this.running() && !this.searching() && this.preview() !== null && this.summary().occurrences > 0,
  );

  private readonly previewMutation = injectMutation(() => ({
    mutationFn: ({ request, signal: abort }: { request: GlobalReplaceRequest; signal: AbortSignal }) =>
      apiFetch<GlobalReplacePreview>('/api/v1/search-replace?action=global-preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
        signal: abort,
      }),
  }));
  private readonly executeMutation = injectMutation(() => ({
    mutationFn: (request: GlobalReplaceRequest) =>
      apiFetch<GlobalReplaceResult>('/api/v1/search-replace?action=global-execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      }),
  }));

  /** The one preview request that may still land (#324). */
  private previewAbort: AbortController | null = null;
  /** The progress reader of a running replace; closed if the page goes away. */
  private runAbort: AbortController | null = null;
  private attachment: Attachment | null = null;
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      this.dropSearch();
      this.runAbort?.abort();
      this.detach();
    });
    this.attachToRunning();
  }

  setSearchText(text: string): void {
    this.editTerms(() => this.searchTextState.set(text));
  }

  setReplaceText(text: string): void {
    this.editTerms(() => this.replaceTextState.set(text));
  }

  setCaseSensitive(on: boolean): void {
    this.editTerms(() => this.caseSensitiveState.set(on));
  }

  setWholeWord(on: boolean): void {
    this.editTerms(() => this.wholeWordState.set(on));
  }

  toggleTarget(id: ReplaceTargetId, on: boolean): void {
    this.checkedState.update((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  selectAll(): void {
    this.checkedState.set(new Set(REPLACE_TARGET_IDS));
  }

  selectNone(): void {
    this.checkedState.set(new Set());
  }

  async search(): Promise<void> {
    if (!this.canSearch()) return;
    this.previewAbort?.abort();
    const controller = new AbortController();
    this.previewAbort = controller;
    const key = this.inputKey();
    this.searchingKey.set(key);
    this.failedSearch.set(null);
    this.resultState.set(null);
    this.runErrorState.set(null);
    try {
      const preview = await this.previewMutation.mutateAsync({
        request: { ...this.terms(), targets: [...REPLACE_TARGET_IDS] },
        signal: controller.signal,
      });
      if (this.previewAbort !== controller) return;
      this.previewed.set({ preview, key });
    } catch (err) {
      if (this.previewAbort !== controller) return;
      this.failedSearch.set({ key, message: apiErrorMessage(err, 'The search could not be carried out') });
    } finally {
      if (this.previewAbort === controller) this.previewAbort = null;
      // Cleared by key, not by controller: an input changed mid-search drops
      // the controller, and changing it back must not read as still searching.
      this.searchingKey.update((current) => (current === key ? null : current));
    }
  }

  async replace(): Promise<void> {
    const preview = this.preview();
    if (!this.canReplace() || !preview) return;
    const checked = this.checked();
    const targets = preview.targets.filter((target) => checked.has(target.id) && target.records > 0).map((target) => target.id);
    if (targets.length === 0) return;

    // What is confirmed is what is run, whatever changes while the question is up.
    const terms = this.terms();
    const { occurrences, records, classes } = this.summary();
    const confirmed = await this.dialogs.confirm({
      body:
        `This will rewrite ${occurrences.toLocaleString('en-US')} ` +
        `${occurrences === 1 ? 'occurrence' : 'occurrences'} in ` +
        `${records.toLocaleString('en-US')} ${records === 1 ? 'record' : 'records'} ` +
        `across ${classes} ${classes === 1 ? 'class' : 'classes'}. ` +
        'It cannot be undone. Continue?',
      confirmLabel: 'Replace all',
      tone: 'danger',
    });
    if (!confirmed || this.destroyed) return;

    // From here the page speaks for its own run: a watcher of another's, or a
    // first look at what is running that has yet to answer, would end it (#798).
    this.detach();
    this.reattachedState.set(false);
    this.stoppingState.set(false);

    const progressId = clientUuid();
    const controller = new AbortController();
    this.runAbort = controller;
    this.runningState.set(true);
    this.runErrorState.set(null);
    this.resultState.set(null);
    this.progressState.set({ ...IDLE_PROGRESS, total: targets.length });

    // Open the reader BEFORE the POST so the first class cannot be missed.
    void readReplaceProgress(progressId, controller.signal, (event) => this.applyProgress(event));

    try {
      this.resultState.set(await this.executeMutation.mutateAsync({ ...terms, targets, progressId }));
    } catch (err) {
      if (err instanceof ApiFetchError && err.status === 409) {
        // Refused before it began: another replace holds the run lock. Nothing
        // of ours was written. The server says which kind it is; if it is one
        // this page can follow, attaching puts its own notice up instead.
        console.debug('[GlobalSearchReplace] Replace refused: another is running');
        this.runErrorState.set(apiErrorMessage(err, 'Another search and replace is still running. Wait for it to finish, then search again.'));
        this.attachToRunning(ALREADY_RUNNING_NOTICE);
      } else {
        // No transaction spans the classes, so a run that failed part-way (or
        // whose answer was lost in transit) may already have rewritten some.
        this.runErrorState.set(`${apiErrorMessage(err, 'The replacement could not be carried out')} ${PARTIAL_RUN_WARNING}`);
      }
    } finally {
      controller.abort();
      if (this.runAbort === controller) this.runAbort = null;
      // Succeeded or not, the text the preview described may have changed.
      this.settleRun();
    }
  }

  async stop(): Promise<void> {
    if (!this.running() || this.stopping()) return;
    this.stoppingState.set(true);
    try {
      await apiFetch<{ stopRequested: boolean }>('/api/v1/search-replace?action=global-stop', { method: 'POST' });
    } catch (err) {
      console.debug('[GlobalSearchReplace] Stop request not taken', { error: apiErrorMessage(err, 'unknown') });
      // Ended while we asked: the page already shows how.
      if (this.destroyed || !this.running()) return;
      this.stoppingState.set(false);
      // 409: the run had ended on its own, or our POST had yet to claim the lock.
      if (err instanceof ApiFetchError && err.status === 409) this.toasts.info(NOTHING_TO_STOP);
      else this.toasts.error(STOP_FAILED);
    }
  }

  startAgain(): void {
    this.dropSearch();
    this.previewed.set(null);
    this.resultState.set(null);
    this.runErrorState.set(null);
    this.failedSearch.set(null);
    this.searchingKey.set(null);
  }

  private terms(): Pick<GlobalReplaceRequest, 'searchText' | 'replaceText' | 'caseSensitive' | 'wholeWord'> {
    return {
      searchText: this.searchText(),
      replaceText: this.replaceText(),
      caseSensitive: this.caseSensitive(),
      wholeWord: this.wholeWord(),
    };
  }

  /**
   * Any change to what a preview describes makes it stale. The shown preview,
   * search state and error are all keyed to the inputs they were made for, so
   * they vanish at once; this only aborts a request still in flight so a late
   * answer cannot land.
   */
  private editTerms(change: () => void): void {
    const before = this.inputKey();
    change();
    if (this.inputKey() !== before) this.dropSearch();
  }

  private dropSearch(): void {
    this.previewAbort?.abort();
    this.previewAbort = null;
  }

  private applyProgress(event: GlobalReplaceProgressEvent): void {
    if (event.kind === 'target') {
      this.progressState.set({
        targetId: event.targetId,
        label: event.label,
        index: event.index,
        total: event.total,
        done: 0,
        of: 0,
      });
    } else if (event.kind === 'progress') {
      this.progressState.update((previous) => ({ ...previous, targetId: event.targetId, done: event.done, of: event.total }));
    }
  }

  /** Everything a run ending does to the page, whoever started the run. */
  private settleRun(): void {
    this.previewAbort?.abort();
    this.previewed.set(null);
    for (const queryKey of REWRITTEN_NAMESPACES) {
      void this.queryClient.invalidateQueries({ queryKey });
    }
    this.runningState.set(false);
    this.stoppingState.set(false);
    this.reattachedState.set(false);
    this.progressState.set(IDLE_PROGRESS);
  }

  private detach(): void {
    const attachment = this.attachment;
    this.attachment = null;
    if (!attachment) return;
    attachment.controller.abort();
    if (attachment.pollTimer) clearTimeout(attachment.pollTimer);
  }

  /**
   * Ask what is running and, if a replace is, show it, follow its progress and
   * read its result when it ends. Runs when the page opens (a run started in
   * another tab, or before a reload) and again when our own replace is refused
   * with 409 because one is already running. `notice` is what the page says
   * once it has found a run to follow.
   */
  private attachToRunning(notice: string | null = null): void {
    this.detach();
    if (this.destroyed) return;
    const attachment: Attachment = { controller: new AbortController(), pollTimer: null };
    this.attachment = attachment;
    void this.follow(attachment, notice);
  }

  private async follow(attachment: Attachment, notice: string | null): Promise<void> {
    const { signal: aborted } = attachment.controller;
    const readStatus = () => apiFetch<GlobalReplaceStatus>(STATUS_URL, { signal: aborted });

    let status: GlobalReplaceStatus;
    try {
      status = await readStatus();
    } catch {
      return;
    }
    const run = status.running;
    if (!run || aborted.aborted) return;
    console.debug('[GlobalSearchReplace] Re-attaching to a running replace', { progressId: run.progressId });

    this.editTerms(() => {
      this.searchTextState.set(run.searchText);
      this.replaceTextState.set(run.replaceText);
      this.caseSensitiveState.set(run.caseSensitive);
      this.wholeWordState.set(run.wholeWord);
    });
    this.resultState.set(null);
    this.runErrorState.set(notice);
    this.runningState.set(true);
    this.reattachedState.set(true);
    this.stoppingState.set(run.stopRequested);
    this.progressState.set({ ...IDLE_PROGRESS, total: run.targets.length });
    if (run.progressId) {
      // The bus buffers per id, so the reader replays what it missed.
      void readReplaceProgress(run.progressId, aborted, (event) => this.applyProgress(event));
    }

    const pollLater = () => {
      attachment.pollTimer = setTimeout(() => void poll(), REATTACH_POLL_MS);
    };
    const poll = async () => {
      if (aborted.aborted) return;
      try {
        const next = await readStatus();
        if (aborted.aborted) return;
        if (next.running && next.running.progressId === run.progressId) {
          this.stoppingState.set(next.running.stopRequested);
          pollLater();
          return;
        }
        const last = next.last;
        if (last && last.progressId === run.progressId && last.result) {
          this.runErrorState.set(null);
          this.resultState.set(last.result);
        } else if (last && last.progressId === run.progressId && last.error) {
          this.runErrorState.set(`The replacement failed: ${last.error} ${PARTIAL_RUN_WARNING}`);
        } else {
          this.runErrorState.set(`The replacement ended, but its result could not be read. ${PARTIAL_RUN_WARNING}`);
        }
        this.settleRun();
      } catch {
        if (!aborted.aborted) pollLater();
      }
    };
    pollLater();
  }
}
