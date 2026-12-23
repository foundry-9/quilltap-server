import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { SearchReplacePreview, SearchReplaceResult, SearchReplaceScope } from '@/lib/search-replace/types';
import {
  WIZARD_STEPS,
  canGoBackFrom,
  canProceedFrom,
  initialStateFor,
  type SearchReplaceState,
} from '@/lib/ui/search-replace/scoped-replace';

const PREVIEW_DEBOUNCE_MS = 300;

/**
 * The state of the Search & Replace wizard for one chat or one character: the
 * port of `useSearchReplace` (`components/tools/search-replace/hooks/`). The
 * dialog provides one for each opening.
 *
 * A preview is of the words, the scope and the kinds it was asked for: a
 * change to any of them drops it, and an answer to an older question is not
 * taken (#324), so nothing is ever confirmed against another search's count.
 */
@Injectable()
export class ScopedSearchReplace {
  private readonly state = signal<SearchReplaceState>(initialStateFor(undefined));
  private inFlight: AbortController | null = null;
  private finished: (result: SearchReplaceResult | null) => void = () => {};

  readonly current = this.state.asReadonly();
  readonly stepIndex = computed(() => WIZARD_STEPS.findIndex((step) => step.id === this.state().currentStep));
  readonly canProceed = computed(() => canProceedFrom(this.state()));
  readonly canGoBack = computed(() => canGoBackFrom(this.state().currentStep));

  /** What a preview is of. */
  private readonly question = computed(
    () => {
      const { scope, searchText, replaceText, includeMessages, includeMemories } = this.state();
      return { scope, searchText, replaceText, includeMessages, includeMemories };
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );
  private readonly searching = computed(() => this.state().currentStep === 'search');

  constructor() {
    effect((onCleanup) => {
      const question = this.question();
      const searching = this.searching();
      untracked(() => {
        // Coming back to the same question keeps its answer.
        if (this.answered !== question) this.set({ preview: null, loadingPreview: false });
      });
      if (!searching || !question.scope || !question.searchText.trim()) return;
      const timer = setTimeout(() => void this.preview(question), PREVIEW_DEBOUNCE_MS);
      onCleanup(() => {
        clearTimeout(timer);
        this.inFlight?.abort();
        this.inFlight = null;
      });
    });
    inject(DestroyRef).onDestroy(() => this.inFlight?.abort());
  }

  /** The question the preview shown answers. */
  private answered: unknown = null;

  /** Called once by the dialog. `finished` hears how a replace ended: its result, or null when it failed. */
  begin(scope: SearchReplaceScope | undefined, finished: (result: SearchReplaceResult | null) => void): void {
    this.state.set(initialStateFor(scope));
    this.finished = finished;
  }

  set(patch: Partial<SearchReplaceState>): void {
    this.state.update((state) => ({ ...state, ...patch }));
  }

  private request<T>(action: 'preview' | 'execute', body: unknown, abort?: AbortSignal): Promise<T> {
    return apiFetch<T>(`/api/v1/search-replace?action=${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(abort ? { signal: abort } : {}),
    });
  }

  private async preview(question: unknown): Promise<void> {
    const controller = new AbortController();
    this.inFlight = controller;
    this.set({ loadingPreview: true, previewError: null });
    try {
      const preview = await this.request<SearchReplacePreview>('preview', question, controller.signal);
      if (this.inFlight !== controller) return;
      this.answered = question;
      this.set({ preview });
    } catch (err) {
      if (this.inFlight !== controller) return;
      const previewError = apiErrorMessage(err, 'Failed to fetch preview');
      console.error('[ScopedSearchReplace] Preview fetch error', { error: previewError });
      this.set({ previewError });
    } finally {
      if (this.inFlight === controller) {
        this.inFlight = null;
        this.set({ loadingPreview: false });
      }
    }
  }

  next(): void {
    if (!this.canProceed()) return;
    if (this.state().currentStep === 'confirm') {
      void this.execute();
      return;
    }
    this.set({ currentStep: WIZARD_STEPS[this.stepIndex() + 1].id });
  }

  back(): void {
    if (this.canGoBack()) this.set({ currentStep: WIZARD_STEPS[this.stepIndex() - 1].id, confirmed: false });
  }

  private async execute(): Promise<void> {
    this.set({ executing: true, error: null, currentStep: 'processing', executionPhase: 'Starting...' });
    try {
      const result = await this.request<SearchReplaceResult>('execute', this.question());
      this.set({ result, currentStep: 'results' });
      this.finished(result);
    } catch (err) {
      const error = apiErrorMessage(err, 'Failed to execute search/replace');
      console.error('[ScopedSearchReplace] Execute error', { error });
      this.set({ error, currentStep: 'results' });
      this.finished(null);
    } finally {
      this.set({ executing: false, executionPhase: '' });
    }
  }
}
