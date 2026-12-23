'use client';

/**
 * useCharacterOptimizer Hook
 *
 * State management for the Character Optimizer ("Refine from Memories &
 * Instructions").
 * Handles SSE streaming from the optimize-stream endpoint, suggestion review,
 * and applying accepted changes back to the character.
 */

import { useState, useCallback, useRef } from 'react';
import { applyAcceptedRefinements } from '@/lib/ui/character/optimizer-apply';
import { parseAgentSseLine, splitSseBuffer } from '@/components/agent-stream/parse-agent-stream';
import { errorSentence } from '@/lib/api/contract/errors';
import type {
  OptimizerPhase,
  SuggestionDecision,
  OptimizerAnalysis,
  OptimizerSuggestion,
  OptimizerFilterOptions,
  OptimizerOutputMode,
  OptimizerSourceOptions,
  OptimizerSubStep,
} from '../types';
import { getErrorMessage } from '@/lib/error-utils';

/** Where the suggestion passes stand: which are in flight, and how many are done. */
export interface OptimizerPassProgress {
  active: OptimizerSubStep[];
  completed: number;
  total: number;
}

interface UseCharacterOptimizerReturn {
  // Phase state
  phase: OptimizerPhase;
  analysis: OptimizerAnalysis | null;
  suggestions: OptimizerSuggestion[];
  currentIndex: number;
  decisions: Map<string, SuggestionDecision>;
  editedValues: Map<string, string>;
  error: string | null;
  memoryCount: number;
  filteredCount: number;
  loading: boolean;
  progressStep: string | null;
  /** The suggestion passes under way: several run at once. Null outside the generating step. */
  progressPasses: OptimizerPassProgress | null;
  noSuggestionsMessage: string | null;
  applying: boolean;
  startedAt: number | null;
  suggestionsFilePath: string | null;

  // Actions
  startOptimization: (
    characterId: string,
    connectionProfileId: string,
    filterOptions?: OptimizerFilterOptions,
    outputMode?: OptimizerOutputMode,
    sourceOptions?: OptimizerSourceOptions,
  ) => Promise<void>;
  decideSuggestion: (id: string, decision: SuggestionDecision) => void;
  editSuggestion: (id: string, newValue: string) => void;
  goToSuggestion: (index: number) => void;
  nextSuggestion: () => void;
  prevSuggestion: () => void;
  getAcceptedChanges: () => Array<{ suggestion: OptimizerSuggestion; finalValue: string }>;
  /**
   * Applies the accepted suggestions. Resolves `true` when every write
   * succeeded and `false` when any failed (the message is in `error`) — the
   * caller branches on this, never on `error`, which a closure reads stale
   * (#238).
   */
  applyChanges: (characterId: string) => Promise<boolean>;
  reset: () => void;
  setPhase: (phase: OptimizerPhase) => void;
}

export function useCharacterOptimizer(): UseCharacterOptimizerReturn {
  const [phase, setPhase] = useState<OptimizerPhase>('preflight');
  const [analysis, setAnalysis] = useState<OptimizerAnalysis | null>(null);
  const [suggestions, setSuggestions] = useState<OptimizerSuggestion[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [decisions, setDecisions] = useState<Map<string, SuggestionDecision>>(new Map());
  const [editedValues, setEditedValues] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [memoryCount, setMemoryCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [progressStep, setProgressStep] = useState<string | null>(null);
  const [progressPasses, setProgressPasses] = useState<OptimizerPassProgress | null>(null);
  const [noSuggestionsMessage, setNoSuggestionsMessage] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [filteredCount, setFilteredCount] = useState(0);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [suggestionsFilePath, setSuggestionsFilePath] = useState<string | null>(null);
  const outputModeRef = useRef<OptimizerOutputMode>('apply');

  // Ref to track current suggestions count during async streaming
  const suggestionsRef = useRef<OptimizerSuggestion[]>([]);

  const startOptimization = useCallback(
    async (
      characterId: string,
      connectionProfileId: string,
      filterOptions?: OptimizerFilterOptions,
      outputMode: OptimizerOutputMode = 'apply',
      sourceOptions?: OptimizerSourceOptions,
    ) => {
    outputModeRef.current = outputMode;
    setLoading(true);
    setError(null);
    setAnalysis(null);
    setSuggestions([]);
    suggestionsRef.current = [];
    setCurrentIndex(0);
    setDecisions(new Map());
    setEditedValues(new Map());
    setProgressStep(null);
    setProgressPasses(null);
    setNoSuggestionsMessage(null);
    setFilteredCount(0);
    setStartedAt(Date.now());
    setSuggestionsFilePath(null);
    setPhase('progress');

    try {
      const requestBody: Record<string, unknown> = { connectionProfileId, outputMode };
      if (filterOptions) {
        requestBody.maxMemories = filterOptions.maxMemories;
        requestBody.searchQuery = filterOptions.searchQuery;
        requestBody.useSemanticSearch = filterOptions.useSemanticSearch;
        requestBody.sinceDate = filterOptions.sinceDate;
        requestBody.beforeDate = filterOptions.beforeDate;
      }
      if (sourceOptions) {
        requestBody.useMemories = sourceOptions.useMemories;
        requestBody.instructions = sourceOptions.instructions;
      }

      const response = await fetch(`/api/v1/characters/${characterId}?action=optimize-stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      if (!response.ok) {
        const errorData = await response.json();
        throw new Error(errorSentence(errorData) ?? 'The refinement endeavour encountered an unexpected impediment.');
      }

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        // The last incomplete line stays in the buffer for the next chunk.
        const { lines, rest } = splitSseBuffer(buffer, decoder.decode(value, { stream: true }));
        buffer = rest;

        for (const line of lines) {
          const event = parseAgentSseLine(line);
          if (!event) continue;

          switch (event.type) {
            case 'start':
              setLoading(true);
              setPhase('progress');
              break;

            case 'step_start':
              setProgressStep(event.step as string);
              if (event.step !== 'generating') {
                setProgressPasses(null);
              }
              break;

            case 'substep_start':
              if (event.subStep) {
                const started = event.subStep as OptimizerSubStep;
                setProgressPasses((prev) => ({
                  active: [...(prev?.active ?? []), started].sort((a, b) => a.index - b.index),
                  completed: prev?.completed ?? 0,
                  total: started.total,
                }));
              }
              break;

            case 'substep_complete':
              if (event.subStep) {
                const finished = event.subStep as OptimizerSubStep;
                setProgressPasses((prev) => ({
                  active: (prev?.active ?? []).filter((pass) => pass.index !== finished.index),
                  completed: (prev?.completed ?? 0) + 1,
                  total: finished.total,
                }));
              }
              // Accumulate suggestions incrementally so the user sees the
              // count climb as per-item passes finish.
              if (Array.isArray(event.partialSuggestions)) {
                const partial = event.partialSuggestions as OptimizerSuggestion[];
                if (partial.length > 0) {
                  const next = [...suggestionsRef.current, ...partial];
                  suggestionsRef.current = next;
                  setSuggestions(next);
                }
              }
              break;

            case 'step_complete':
              if (event.step === 'loading') {
                setMemoryCount((event.memoryCount as number) ?? 0);
                if (event.filteredCount !== undefined) {
                  setFilteredCount(event.filteredCount as number);
                }
              } else if (event.step === 'analyzing') {
                setAnalysis(event.analysis as OptimizerAnalysis);
              } else if (event.step === 'generating') {
                const newSuggestions = event.suggestions as OptimizerSuggestion[];
                suggestionsRef.current = newSuggestions;
                setSuggestions(newSuggestions);
                setProgressPasses(null);
              }
              break;

            case 'suggestions_file_written':
              setSuggestionsFilePath((event.suggestionsFilePath as string) ?? null);
              break;

            case 'done': {
              const doneSuggestions = event.suggestions as OptimizerSuggestion[] | undefined;
              if (doneSuggestions?.length) {
                suggestionsRef.current = doneSuggestions;
                setSuggestions(doneSuggestions);
              }
              const filePath = (event.suggestionsFilePath as string | undefined) ?? null;
              if (filePath) setSuggestionsFilePath(filePath);
              setLoading(false);
              setProgressStep(null);
              setProgressPasses(null);
              if (outputModeRef.current === 'suggestions-file' && filePath) {
                setPhase('suggestions-file-written');
              } else if (suggestionsRef.current.length > 0) {
                setPhase('review');
              } else {
                setNoSuggestionsMessage(
                  'The dossier has been consulted most thoroughly, yet your character appears already quite splendidly rendered. No refinements were deemed necessary by our panel of discerning automata.'
                );
              }
              break;
            }

            case 'error':
              setError(
                (event.error as string) ??
                  'An unforeseen calamity has befallen the refinement process.'
              );
              setLoading(false);
              break;
          }
        }
      }

      // Stream ended without a 'done' event — handle gracefully
      setLoading(false);
      if (suggestionsRef.current.length > 0) {
        setPhase('review');
      }
    } catch (err) {
      const errorMessage =
        getErrorMessage(err, 'The refinement endeavour encountered an unexpected impediment.');
      setError(errorMessage);
      setLoading(false);
    }
  }, []);

  const decideSuggestion = useCallback((id: string, decision: SuggestionDecision) => {
    setDecisions((prev) => {
      const next = new Map(prev);
      next.set(id, decision);
      return next;
    });
  }, []);

  const editSuggestion = useCallback((id: string, newValue: string) => {
    setEditedValues((prev) => {
      const next = new Map(prev);
      next.set(id, newValue);
      return next;
    });
    setDecisions((prev) => {
      const next = new Map(prev);
      next.set(id, 'edited');
      return next;
    });
  }, []);

  const goToSuggestion = useCallback((index: number) => {
    if (index >= 0 && index < suggestionsRef.current.length) {
      setCurrentIndex(index);
    }
  }, []);

  const nextSuggestion = useCallback(() => {
    setCurrentIndex((prev) => Math.min(prev + 1, suggestionsRef.current.length - 1));
  }, []);

  const prevSuggestion = useCallback(() => {
    setCurrentIndex((prev) => Math.max(prev - 1, 0));
  }, []);

  const getAcceptedChanges = useCallback(
    (): Array<{ suggestion: OptimizerSuggestion; finalValue: string }> => {
      return suggestions
        .filter((s) => {
          const decision = decisions.get(s.id);
          return decision === 'accepted' || decision === 'edited';
        })
        .map((s) => ({
          suggestion: s,
          finalValue:
            decisions.get(s.id) === 'edited'
              ? (editedValues.get(s.id) ?? s.proposedValue)
              : s.proposedValue,
        }));
    },
    [suggestions, decisions, editedValues]
  );

  const applyChanges = useCallback(
    async (characterId: string): Promise<boolean> => {
      const accepted = getAcceptedChanges();
      if (accepted.length === 0) return true;

      setApplying(true);
      setError(null);

      try {
        const errors = await applyAcceptedRefinements(
          characterId,
          accepted.map((change) => ({
            ...change,
            edited: decisions.get(change.suggestion.id) === 'edited',
          })),
        );
        if (errors.length > 0) {
          throw new Error(errors.join(' '));
        }
        return true;
      } catch (err) {
        const errorMessage =
          getErrorMessage(err, 'The application of refinements met with an unforeseen impediment.');
        setError(errorMessage);
        return false;
      } finally {
        setApplying(false);
      }
    },
    [getAcceptedChanges, decisions]
  );

  const reset = useCallback(() => {
    setPhase('preflight');
    setAnalysis(null);
    setSuggestions([]);
    suggestionsRef.current = [];
    setCurrentIndex(0);
    setDecisions(new Map());
    setEditedValues(new Map());
    setError(null);
    setMemoryCount(0);
    setLoading(false);
    setProgressStep(null);
    setProgressPasses(null);
    setNoSuggestionsMessage(null);
    setApplying(false);
    setFilteredCount(0);
    setStartedAt(null);
    setSuggestionsFilePath(null);
    outputModeRef.current = 'apply';
  }, []);

  return {
    phase,
    analysis,
    suggestions,
    currentIndex,
    decisions,
    editedValues,
    error,
    memoryCount,
    filteredCount,
    loading,
    progressStep,
    progressPasses,
    noSuggestionsMessage,
    applying,
    startedAt,
    suggestionsFilePath,
    startOptimization,
    decideSuggestion,
    editSuggestion,
    goToSuggestion,
    nextSuggestion,
    prevSuggestion,
    getAcceptedChanges,
    applyChanges,
    reset,
    setPhase,
  };
}
