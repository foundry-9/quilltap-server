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
import { applyCharacterFieldUpdates } from '../../apply-character-field-updates';
import { wardrobeCollectionUrl, wardrobeItemUrl } from '@/lib/wardrobe/wardrobe-container';
import { parseAgentSseLine, splitSseBuffer } from '@/components/agent-stream/parse-agent-stream';
import {
  PHYSICAL_TEXT_FIELDS,
  mergePhysicalDescription,
  type PhysicalTextField,
} from '@/components/characters/hooks/useCharacterAutosave';
import type { CharacterPhysicalDescription } from '@/components/characters/types';
import { errorSentence } from '@/lib/api/contract/errors';

const isPhysicalTextField = (key: string): key is PhysicalTextField =>
  (PHYSICAL_TEXT_FIELDS as readonly string[]).includes(key);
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
        err instanceof Error
          ? err.message
          : 'The refinement endeavour encountered an unexpected impediment.';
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
        // Fetch current character so array/object fields can be merged rather
        // than clobbered (the PUT body replaces scenarios / physicalDescription
        // wholesale, so we must send the full, merged value).
        const fetchResponse = await fetch(`/api/v1/characters/${characterId}`);
        if (!fetchResponse.ok) {
          throw new Error('Could not retrieve the character dossier for amendment.');
        }
        const characterData = await fetchResponse.json();
        const character =
          (characterData.character ?? characterData.data ?? characterData) as Record<
            string,
            unknown
          >;

        // Fields that map 1:1 onto the PUT body.
        const simpleFields = [
          'identity',
          'description',
          'manifesto',
          'personality',
          'exampleDialogues',
        ];

        // PUT-body payload (simple fields, talkativeness, scenarios, physicalDescription).
        const updatePayload: Record<string, unknown> = {};
        // System prompts persist through their own dedicated endpoints — the
        // PUT body strips `systemPrompts`, so collect them separately.
        const scenarioUpdates: Array<{ subId: string; finalValue: string }> = [];
        const physicalUpdates: Partial<Record<PhysicalTextField, string>> = {};
        const promptUpdates: Array<{ subId: string; finalValue: string }> = [];
        const promptCreates: Array<{ name: string; finalValue: string }> = [];
        const wardrobeUpdates: Array<{ subId: string; finalValue: string }> = [];
        const wardrobeCreates: Array<{ suggestion: OptimizerSuggestion; finalValue: string }> = [];
        const aliasAdditions: string[] = [];

        for (const { suggestion, finalValue } of accepted) {
          const field = suggestion.field;
          if (simpleFields.includes(field)) {
            updatePayload[field] = finalValue;
          } else if (field === 'talkativeness') {
            const n = parseFloat(finalValue);
            if (!Number.isNaN(n)) {
              updatePayload.talkativeness = Math.min(1, Math.max(0.1, n));
            }
          } else if (field === 'scenarios') {
            // New scenarios are no longer proposed; only refinements (with a subId) apply.
            if (suggestion.subId) {
              scenarioUpdates.push({ subId: suggestion.subId, finalValue });
            }
          } else if (field === 'physicalDescription') {
            // The sub-field rides on suggestion.subId; anything else is ignored.
            const key = suggestion.subId;
            if (key && isPhysicalTextField(key)) {
              physicalUpdates[key] = finalValue;
            }
          } else if (field === 'systemPrompt') {
            if (suggestion.subId) {
              promptUpdates.push({ subId: suggestion.subId, finalValue });
            } else {
              const name =
                suggestion.name?.trim() || suggestion.title?.trim() || 'Refined Prompt';
              promptCreates.push({ name, finalValue });
            }
          } else if (field === 'wardrobeItems') {
            if (suggestion.subId) {
              wardrobeUpdates.push({ subId: suggestion.subId, finalValue });
            } else if (suggestion.wardrobeItem) {
              wardrobeCreates.push({ suggestion, finalValue });
            }
          } else if (field === 'aliases') {
            const alias = finalValue.trim();
            if (alias) aliasAdditions.push(alias);
          }
        }

        // Alias additions join the existing aliases; the server drops duplicates.
        if (aliasAdditions.length > 0) {
          updatePayload.aliases = [...((character['aliases'] as string[] | undefined) ?? []), ...aliasAdditions];
        }

        // Physical-description refinements: the text fields of the one record,
        // changed ones replaced. The id and timestamps are the server's.
        if (Object.keys(physicalUpdates).length > 0) {
          updatePayload.physicalDescription = mergePhysicalDescription(
            (character['physicalDescription'] as CharacterPhysicalDescription | null | undefined) ?? null,
            physicalUpdates,
          );
        }

        // Fan the updates out: the main PUT, then the per-item prompt and
        // scenario routes. Keep the optimizer's voiced fallback strings for
        // partial failures.
        const { errors } = await applyCharacterFieldUpdates(characterId, {
          mainUpdates: updatePayload,
          promptUpdates: promptUpdates.map(({ subId, finalValue }) => ({
            id: subId,
            content: finalValue,
          })),
          promptCreates: promptCreates.map(({ name, finalValue }) => ({
            name,
            content: finalValue,
          })),
          // Scenario refinements go through the per-item route: an archived
          // scenario stays archived and a description stays put (#150).
          scenarioUpdates: scenarioUpdates.map(({ subId, finalValue }) => ({ id: subId, content: finalValue })),
          messages: {
            promptUpdateFailed: 'A system prompt refinement could not be saved.',
            promptCreateFailed: (name) => `The new system prompt "${name}" could not be saved.`,
            mainPutFailed: 'The amendments could not be inscribed into the character record.',
          },
        });

        // Wardrobe changes go through the dedicated wardrobe endpoints.
        const wardrobeErrors: string[] = [];
        for (const { subId, finalValue } of wardrobeUpdates) {
          try {
            const res = await fetch(wardrobeItemUrl({ scope: 'character', id: characterId }, subId), {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ description: finalValue }),
            });
            if (!res.ok) {
              wardrobeErrors.push('A wardrobe item refinement could not be saved.');
            }
          } catch {
            wardrobeErrors.push('A wardrobe item refinement could not be saved.');
          }
        }
        for (const { suggestion, finalValue } of wardrobeCreates) {
          const item = suggestion.wardrobeItem;
          if (!item) continue;
          // If the operator amended the suggestion, their text becomes the
          // item's description; the structured payload supplies the rest.
          const description =
            decisions.get(suggestion.id) === 'edited' ? finalValue : item.description;
          try {
            const res = await fetch(wardrobeCollectionUrl({ scope: 'character', id: characterId }), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                title: item.title,
                description: description || null,
                imagePrompt: item.imagePrompt || null,
                types: item.types,
                appropriateness: item.appropriateness || null,
                isDefault: item.isDefault === true,
              }),
            });
            if (!res.ok) {
              wardrobeErrors.push(`The new wardrobe item "${item.title}" could not be saved.`);
            }
          } catch {
            wardrobeErrors.push(`The new wardrobe item "${item.title}" could not be saved.`);
          }
        }

        const allErrors = [...errors, ...wardrobeErrors];
        if (allErrors.length > 0) {
          throw new Error(allErrors.join(' '));
        }
        return true;
      } catch (err) {
        const errorMessage =
          err instanceof Error
            ? err.message
            : 'The application of refinements met with an unforeseen impediment.';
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
