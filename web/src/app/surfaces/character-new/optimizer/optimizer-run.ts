import { DestroyRef, computed, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type {
  OptimizerAnalysis,
  OptimizerFilterOptions,
  OptimizerOutputMode,
  OptimizerPhase,
  OptimizerSourceOptions,
  OptimizerSubStep,
  OptimizerSuggestion,
  SuggestionDecision,
} from '@/lib/ui/character/optimizer';
import { applyAcceptedRefinements } from '@/lib/ui/character/optimizer-apply';

import { postEventStream } from '../../../data/event-stream';
import { ToastService } from '../../../ui/toast.service';

/** Where the suggestion passes stand: which are in flight, and how many are done. */
export interface OptimizerPassProgress {
  active: OptimizerSubStep[];
  completed: number;
  total: number;
}

/** A suggestion pass that did not finish, and the reason given. */
export interface OptimizerFailedPass {
  label: string;
  error: string;
}

/** What a run is asked for. */
export interface OptimizerRequest {
  connectionProfileId: string;
  filters: OptimizerFilterOptions;
  outputMode: OptimizerOutputMode;
  sources: OptimizerSourceOptions;
}

/** One event of the `optimize-stream` answer. */
interface OptimizerEvent {
  type?: string;
  step?: string;
  subStep?: OptimizerSubStep;
  partialSuggestions?: OptimizerSuggestion[];
  suggestions?: OptimizerSuggestion[];
  suggestionsFilePath?: string;
  memoryCount?: number;
  filteredCount?: number;
  analysis?: OptimizerAnalysis;
  error?: string;
  /** On `substep_complete`: why the pass failed. */
  failure?: string;
  /** On `done`: every pass that failed. */
  failedPasses?: OptimizerFailedPass[];
}

const NO_REFINEMENTS =
  'The dossier has been consulted most thoroughly, yet your character appears already quite splendidly rendered. No refinements were deemed necessary by our panel of discerning automata.';
const CANNOT_REFINE = 'The refinement endeavour encountered an unexpected impediment.';
const BROKE_OFF = 'The refinement broke off before it was finished — do try again.';
const BROKE_OFF_REVIEWABLE = 'The refinement broke off before it was finished. What had arrived by then awaits your judgement.';

/** The passes that came to grief, by name. */
const named = (failed: readonly OptimizerFailedPass[]): string => failed.map(({ label }) => label).join(' · ');
const partlyReviewed = (failed: readonly OptimizerFailedPass[]): string =>
  `Some of the automata laid down their pens before finishing: ${named(failed)}. The other proposals await your judgement.`;
const nothingAndUnfinished = (failed: readonly OptimizerFailedPass[]): string =>
  `The passes that finished had nothing to propose, but others came to grief before they were done — ${failed
    .map(({ label, error }) => `${label}: ${error}`)
    .join('; ')}. Do try again, perhaps with a more capacious model.`;

/**
 * One run of the character optimizer: the stream, the review of what it
 * proposed, and writing what was accepted. Call it in an injection context;
 * destroying the caller stops a run under way.
 *
 * The wording being amended is kept with its own suggestion, and a second try
 * at applying does not make again what the first made (`v5-0-cutover.md` §9,
 * L12).
 */
export function injectOptimizerRun(characterId: () => string) {
  const toasts = inject(ToastService);
  const phase = signal<OptimizerPhase>('preflight');
  const analysis = signal<OptimizerAnalysis | null>(null);
  const suggestions = signal<OptimizerSuggestion[]>([]);
  const index = signal(0);
  const decisions = signal<ReadonlyMap<string, SuggestionDecision>>(new Map());
  const edits = signal<ReadonlyMap<string, string>>(new Map());
  const drafts = signal<ReadonlyMap<string, string>>(new Map());
  const error = signal<string | null>(null);
  const memoryCount = signal(0);
  const filteredCount = signal(0);
  const loading = signal(false);
  const step = signal<string | null>(null);
  const passes = signal<OptimizerPassProgress | null>(null);
  const noSuggestions = signal<string | null>(null);
  const applying = signal(false);
  const startedAt = signal<number | null>(null);
  const filePath = signal<string | null>(null);
  const failedPasses = signal<readonly OptimizerFailedPass[]>([]);

  /** The suggestions whose new prompt or wardrobe item has been made. */
  let created = new Set<string>();
  let controller: AbortController | null = null;
  inject(DestroyRef).onDestroy(() => controller?.abort());

  const accepted = computed(() =>
    suggestions().flatMap((suggestion) => {
      const decision = decisions().get(suggestion.id);
      if (decision !== 'accepted' && decision !== 'edited') return [];
      const edited = decision === 'edited';
      return [{ suggestion, edited, finalValue: edited ? (edits().get(suggestion.id) ?? suggestion.proposedValue) : suggestion.proposedValue }];
    }),
  );

  const clear = (): void => {
    error.set(null);
    analysis.set(null);
    suggestions.set([]);
    index.set(0);
    decisions.set(new Map());
    edits.set(new Map());
    drafts.set(new Map());
    memoryCount.set(0);
    filteredCount.set(0);
    step.set(null);
    passes.set(null);
    noSuggestions.set(null);
    filePath.set(null);
    failedPasses.set([]);
    created = new Set();
  };

  const hear = (event: OptimizerEvent, outputMode: OptimizerOutputMode): void => {
    switch (event.type) {
      case 'step_start':
        step.set(event.step ?? null);
        if (event.step !== 'generating') passes.set(null);
        break;
      case 'substep_start': {
        const started = event.subStep;
        if (!started) break;
        passes.update((now) => ({
          active: (now?.active ?? []).concat(started).sort((a, b) => a.index - b.index),
          completed: now?.completed ?? 0,
          total: started.total,
        }));
        break;
      }
      case 'substep_complete': {
        const finished = event.subStep;
        if (finished) {
          passes.update((now) => ({
            active: (now?.active ?? []).filter((pass) => pass.index !== finished.index),
            completed: (now?.completed ?? 0) + 1,
            total: finished.total,
          }));
        }
        if (finished && event.failure) {
          const failed = { label: finished.label, error: event.failure };
          failedPasses.update((now) => now.concat(failed));
        }
        // They come as each pass ends, so the count climbs.
        const partial = event.partialSuggestions ?? [];
        if (partial.length > 0) suggestions.update((now) => now.concat(partial));
        break;
      }
      case 'step_complete':
        if (event.step === 'loading') {
          memoryCount.set(event.memoryCount ?? 0);
          if (event.filteredCount !== undefined) filteredCount.set(event.filteredCount);
        } else if (event.step === 'analyzing') {
          analysis.set(event.analysis ?? null);
        } else if (event.step === 'generating') {
          suggestions.set(event.suggestions ?? []);
          passes.set(null);
        }
        break;
      case 'suggestions_file_written':
        filePath.set(event.suggestionsFilePath ?? null);
        break;
      case 'done':
        if (event.suggestions?.length) suggestions.set(event.suggestions);
        if (event.suggestionsFilePath) filePath.set(event.suggestionsFilePath);
        if (event.failedPasses) failedPasses.set(event.failedPasses);
        loading.set(false);
        step.set(null);
        passes.set(null);
        if (outputMode === 'suggestions-file' && event.suggestionsFilePath) phase.set('suggestions-file-written');
        else if (suggestions().length > 0) {
          phase.set('review');
          if (failedPasses().length > 0) toasts.warning(partlyReviewed(failedPasses()));
        } else if (failedPasses().length > 0) error.set(nothingAndUnfinished(failedPasses()));
        else noSuggestions.set(NO_REFINEMENTS);
        break;
      case 'error':
        error.set(event.error ?? 'An unforeseen calamity has befallen the refinement process.');
        loading.set(false);
        break;
    }
  };

  const start = async ({ connectionProfileId, filters, outputMode, sources }: OptimizerRequest): Promise<void> => {
    if (loading()) return;
    clear();
    loading.set(true);
    startedAt.set(Date.now());
    phase.set('progress');
    const own = new AbortController();
    controller = own;
    let ended = false;
    try {
      await postEventStream<OptimizerEvent>(
        `/api/v1/characters/${characterId()}?action=optimize-stream`,
        { body: { connectionProfileId, outputMode, ...filters, ...sources }, signal: own.signal, failure: CANNOT_REFINE },
        (event) => {
          ended ||= event.type === 'done' || event.type === 'error';
          hear(event, outputMode);
        },
      );
      // The stream may close with no word of the end: what it did send is
      // reviewed, and either way the reader is told it broke off (#811).
      if (!ended && !own.signal.aborted) {
        if (suggestions().length > 0) {
          phase.set('review');
          toasts.warning(BROKE_OFF_REVIEWABLE);
        } else error.set(BROKE_OFF);
      }
    } catch (caught) {
      if (own.signal.aborted) return;
      error.set(getErrorMessage(caught, CANNOT_REFINE));
    } finally {
      loading.set(false);
    }
  };

  const decide = (id: string, decision: SuggestionDecision): void => decisions.update((now) => new Map(now).set(id, decision));

  const setDraft = (id: string, text: string | null): void =>
    drafts.update((now) => {
      const next = new Map(now);
      if (text === null) next.delete(id);
      else next.set(id, text);
      return next;
    });

  return {
    phase: phase.asReadonly(),
    analysis: analysis.asReadonly(),
    suggestions: suggestions.asReadonly(),
    index: index.asReadonly(),
    decisions: decisions.asReadonly(),
    /** The amended wordings, by suggestion. */
    edits: edits.asReadonly(),
    /** The wordings being amended and not yet accepted, by suggestion. */
    drafts: drafts.asReadonly(),
    error: error.asReadonly(),
    memoryCount: memoryCount.asReadonly(),
    filteredCount: filteredCount.asReadonly(),
    loading: loading.asReadonly(),
    step: step.asReadonly(),
    passes: passes.asReadonly(),
    noSuggestions: noSuggestions.asReadonly(),
    applying: applying.asReadonly(),
    startedAt: startedAt.asReadonly(),
    filePath: filePath.asReadonly(),
    /** The passes that did not finish, so the review is short of them. */
    failedPasses: failedPasses.asReadonly(),
    accepted,
    current: computed(() => suggestions()[index()] ?? null),
    start,
    decide,
    setDraft,
    /** Accept a wording of the operator's own. */
    amend: (id: string, text: string): void => {
      edits.update((now) => new Map(now).set(id, text));
      decide(id, 'edited');
      setDraft(id, null);
    },
    goTo: (to: number): void => index.set(Math.min(Math.max(to, 0), suggestions().length - 1)),
    turnTo: (to: OptimizerPhase): void => phase.set(to),
    /** Write what was accepted. Answers whether every write landed; if not, `error` says which did not. */
    apply: async (): Promise<boolean> => {
      if (applying()) return false;
      if (accepted().length === 0) return true;
      applying.set(true);
      error.set(null);
      try {
        const failures = await applyAcceptedRefinements(characterId(), accepted(), created);
        if (failures.length > 0) throw new Error(failures.join(' '));
        return true;
      } catch (caught) {
        error.set(getErrorMessage(caught, 'The application of refinements met with an unforeseen impediment.'));
        return false;
      } finally {
        applying.set(false);
      }
    },
  };
}
