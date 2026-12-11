'use client';

/**
 * useAIImport Hook
 *
 * State management for the AI character import wizard.
 * Handles file uploads, SSE streaming, and import execution.
 */

import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useConnectionProfilesQuery } from '@/lib/hooks/use-profiles';
import type { ConnectionProfile } from '@/lib/schemas/types';
import type { QuilltapExport } from '@/lib/export/types';
import { triggerDownload } from '@/lib/download-utils';
import { showErrorToast } from '@/lib/toast';
import type {
  WizardUIStep,
  AIImportStepName,
  StepProgress,
  UploadedSourceFile,
  AIImportGenerationState,
} from '../types';
import { pickProfileId } from '@/lib/profiles/pick';
import { errorSentence } from '@/lib/api/contract/errors';
import type { FileUploadedResponse } from '@/lib/api/contract/responses/files';

const INITIAL_STEPS: Record<AIImportStepName, StepProgress> = {
  analyzing: { status: 'pending' },
  character_basics: { status: 'pending' },
  first_message: { status: 'pending' },
  system_prompts: { status: 'pending' },
  physical_descriptions: { status: 'pending' },
  wardrobe_items: { status: 'pending' },
  pronouns: { status: 'pending' },
  memories: { status: 'pending' },
  chats: { status: 'pending' },
  assembly: { status: 'pending' },
  validation: { status: 'pending' },
  repair: { status: 'pending' },
};

/**
 * How many rows an import brought in. The server sends `imported` as a counts
 * object (`QuilltapExportCounts`), never a number (#284).
 */
export function totalImportedCount(imported: unknown): number {
  if (typeof imported === 'number') return imported;
  if (!imported || typeof imported !== 'object') return 0;
  return Object.values(imported as Record<string, unknown>).reduce<number>(
    (n, v) => n + (typeof v === 'number' && Number.isFinite(v) ? v : 0),
    0,
  );
}

export function useAIImport() {
  // Wizard navigation
  const [currentStep, setCurrentStep] = useState<WizardUIStep>(1);

  // Step 1: Source material
  const [uploadedFiles, setUploadedFiles] = useState<UploadedSourceFile[]>([]);
  const [sourceText, setSourceText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Step 2: Configuration
  const {
    data: profiles = [],
    isLoading: loadingProfiles,
    isError: profilesFailed,
  } = useConnectionProfilesQuery<ConnectionProfile>();
  const [pickedProfileId, setProfileId] = useState('');
  // Until the user picks one, the default profile (else the first) is in force.
  const profileId = pickedProfileId || pickProfileId(profiles, { lastResort: 'first' }) || '';
  const [includeMemories, setIncludeMemories] = useState(true);
  const [includeChats, setIncludeChats] = useState(false);

  // Step 3 & 4: Generation
  const [generation, setGeneration] = useState<AIImportGenerationState>({
    generating: false,
    steps: { ...INITIAL_STEPS },
    result: null,
    stepResults: null,
    errors: {},
  });
  const [actionError, setError] = useState<string | null>(null);
  const error = actionError ?? (profilesFailed ? 'Failed to load connection profiles' : null);

  // The running generation's stream. Aborted on unmount, on reset and when a
  // new run starts, so closing the dialog stops the server's LLM steps (#253).
  const generationAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => generationAbortRef.current?.abort(), []);

  // Import state
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{
    success: boolean;
    importedCount: number;
    warnings: string[];
    importedCharacterIds: string[];
  } | null>(null);

  // Computed: Can proceed to next step?
  const canProceed = useMemo(() => {
    switch (currentStep) {
      case 1:
        return uploadedFiles.length > 0 || sourceText.trim().length > 0;
      case 2:
        return !!profileId;
      case 3:
        return !generation.generating;
      case 4:
        return !!generation.result;
      default:
        return false;
    }
  }, [currentStep, uploadedFiles.length, sourceText, profileId, generation.generating, generation.result]);

  // Computed: Character name from results
  const characterName = useMemo(() => {
    if (!generation.stepResults) return null;
    const basics = generation.stepResults.character_basics as { name?: string } | undefined;
    return basics?.name || null;
  }, [generation.stepResults]);

  // Navigation
  const nextStep = useCallback(() => {
    if (currentStep < 4) {
      setCurrentStep((prev) => (prev + 1) as WizardUIStep);
      setError(null);
    }
  }, [currentStep]);

  const prevStep = useCallback(() => {
    if (currentStep > 1) {
      setCurrentStep((prev) => (prev - 1) as WizardUIStep);
      setError(null);
    }
  }, [currentStep]);

  // File upload
  const uploadFiles = useCallback(async (files: File[]) => {
    setUploading(true);
    setUploadError(null);

    try {
      const newFiles: UploadedSourceFile[] = [];

      for (const file of files) {
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch('/api/v1/files?action=upload', {
          method: 'POST',
          body: formData,
        });

        const data = await response.json();
        if (!response.ok) {
          throw new Error(errorSentence(data) ?? `Failed to upload ${file.name}`);
        }

        newFiles.push({
          id: (data as FileUploadedResponse).data.id,
          name: file.name,
          size: file.size,
        });
      }

      setUploadedFiles((prev) => [...prev, ...newFiles]);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed');
    } finally {
      setUploading(false);
    }
  }, []);

  const removeFile = useCallback((fileId: string) => {
    setUploadedFiles((prev) => prev.filter((f) => f.id !== fileId));
  }, []);

  // Generation
  const startGeneration = useCallback(
    async () => {
      setGeneration((prev) => ({
        ...prev,
        generating: true,
        steps: { ...INITIAL_STEPS },
        errors: {},
      }));
      setError(null);

      // Auto-advance to step 3 if not already there
      setCurrentStep(3);

      generationAbortRef.current?.abort();
      const controller = new AbortController();
      generationAbortRef.current = controller;

      try {
        const body = {
          profileId,
          sourceFileIds: uploadedFiles.map((f) => f.id),
          sourceText,
          includeMemories,
          includeChats,
        };

        const response = await fetch('/api/v1/system/tools?action=ai-import-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errorData = await response.json().catch(() => ({}));
          throw new Error(errorSentence(errorData) ?? 'Generation failed');
        }

        // Parse SSE stream
        const reader = response.body?.getReader();
        if (!reader) {
          throw new Error('No response stream');
        }

        const decoder = new TextDecoder();
        let buffer = '';
        let sawDone = false;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (line.startsWith('data: ')) {
              try {
                const event = JSON.parse(line.slice(6));

                switch (event.type) {
                  case 'step_start':
                    setGeneration((prev) => ({
                      ...prev,
                      steps: {
                        ...prev.steps,
                        [event.step as AIImportStepName]: { status: 'in_progress' },
                      },
                    }));
                    break;

                  case 'step_complete':
                    setGeneration((prev) => ({
                      ...prev,
                      steps: {
                        ...prev.steps,
                        [event.step as AIImportStepName]: {
                          status: 'complete',
                          snippet: event.snippet,
                        },
                      },
                    }));
                    break;

                  case 'step_error':
                    setGeneration((prev) => ({
                      ...prev,
                      steps: {
                        ...prev.steps,
                        [event.step as AIImportStepName]: {
                          status: 'error',
                          error: event.error,
                        },
                      },
                      errors: {
                        ...prev.errors,
                        [event.step]: event.error || 'Step failed',
                      },
                    }));
                    break;

                  case 'done':
                    sawDone = true;
                    setGeneration((prev) => ({
                      ...prev,
                      generating: false,
                      result: event.result || prev.result,
                      stepResults: event.stepResults || prev.stepResults,
                      errors: event.errors || prev.errors,
                    }));
                    if (event.result) {
                      // Auto-advance to review step
                      setCurrentStep(4);
                    }
                    if (event.error) {
                      setError(event.error);
                    }
                    break;
                }
              } catch {
                // Ignore parse errors for incomplete JSON
              }
            }
          }
        }

        // The stream ended. A `done` event normally settles the run; if the
        // stream closed without one, say so rather than spin forever (#253).
        if (!sawDone) {
          setError('The generation ended before it finished — do try again.');
          setGeneration((prev) => ({ ...prev, generating: false }));
        }
      } catch (err) {
        if (controller.signal.aborted) {
          // Closed, reset or superseded — nothing to report.
          return;
        }
        const errorMessage = err instanceof Error ? err.message : 'Generation failed';
        setError(errorMessage);
        setGeneration((prev) => ({ ...prev, generating: false }));
        console.error('AI Import generation failed', { error: errorMessage });
      } finally {
        if (generationAbortRef.current === controller) {
          generationAbortRef.current = null;
        }
      }
    },
    [profileId, uploadedFiles, sourceText, includeMemories, includeChats]
  );

  // Import the generated .qtap data. Returns the result (including the created
  // character ids) so callers can act on it immediately without waiting for the
  // importResult state to settle.
  const importCharacter = useCallback(async () => {
    if (!generation.result) return null;

    setImporting(true);
    setError(null);

    try {
      const response = await fetch('/api/v1/system/tools?action=import-execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          exportData: generation.result,
          options: {
            conflictStrategy: 'duplicate',
            importMemories: true,
          },
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(errorSentence(data) ?? 'Import failed');
      }

      const result = {
        success: !!data.success,
        importedCount: totalImportedCount(data.imported),
        warnings: data.warnings || [],
        importedCharacterIds: (data.importedCharacterIds as string[] | undefined) ?? [],
      };
      setImportResult(result);
      return result;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
      return null;
    } finally {
      setImporting(false);
    }
  }, [generation.result]);

  // Save the generated .qtap data to a file instead of (or as well as)
  // importing it. The wizard's result is already a complete, self-contained
  // QuilltapExport (no connection profile, no links to the uploaded source
  // files), and the importer reads this single-JSON shape as readily as the
  // streamed NDJSON one, so the file round-trips through Aurora's import.
  const exportCharacter = useCallback(async () => {
    if (!generation.result) return;
    try {
      const filename = `${qtapFilenameStem(characterName)}.qtap`;
      const blob = new Blob([JSON.stringify(generation.result, null, 2)], {
        type: 'application/json',
      });
      await triggerDownload(blob, filename);
    } catch (err) {
      console.error('AI Import export failed', { error: err instanceof Error ? err.message : String(err) });
      showErrorToast('The .qtap file could not be written — do try again.');
    }
  }, [generation.result, characterName]);

  // Reset wizard completely
  const reset = useCallback(() => {
    generationAbortRef.current?.abort();
    generationAbortRef.current = null;
    setCurrentStep(1);
    setUploadedFiles([]);
    setSourceText('');
    setUploadError(null);
    setGeneration({
      generating: false,
      steps: { ...INITIAL_STEPS },
      result: null,
      stepResults: null,
      errors: {},
    });
    setError(null);
    setImportResult(null);
  }, []);

  // Go back to add more material. The sources and the last result are kept;
  // the next Generate runs the whole pipeline again over everything supplied.
  const addMoreMaterial = useCallback(() => {
    setCurrentStep(1);
    setError(null);
    setImportResult(null);
  }, []);

  return {
    // Wizard state
    currentStep,
    canProceed,
    characterName,
    error,

    // Step 1: Source material
    uploadedFiles,
    sourceText,
    uploading,
    uploadError,
    setSourceText,
    uploadFiles,
    removeFile,

    // Step 2: Configuration
    profiles,
    loadingProfiles,
    profileId,
    includeMemories,
    includeChats,
    setProfileId,
    setIncludeMemories,
    setIncludeChats,

    // Step 3 & 4: Generation
    generation,
    startGeneration,

    // Import
    importing,
    importResult,
    importCharacter,
    exportCharacter,

    // Navigation
    nextStep,
    prevStep,

    // Actions
    reset,
    addMoreMaterial,
  };
}

/**
 * A filename stem from the summoned character's name: path separators and
 * characters Windows or macOS refuse are dropped, runs of whitespace collapse,
 * and an empty result falls back to `character`.
 */
export function qtapFilenameStem(name: string | null | undefined): string {
  const stem = (name ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
    .trim()
    .replace(/^\.+/, '');
  return stem || 'character';
}
