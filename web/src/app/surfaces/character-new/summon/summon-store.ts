import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import type { FileUploadedResponse } from '@/lib/api/contract/responses/files';
import { triggerDownload } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import type { QuilltapExport } from '@/lib/export/types';
import type { SourceNote } from '@/lib/files/source-note';
import { pickProfileId } from '@/lib/profiles/pick';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  INITIAL_STEPS,
  qtapFilenameStem,
  totalImportedCount,
  type AIImportGenerationState,
  type AIImportStepName,
  type StepProgress,
  type UploadedSourceFile,
  type WizardUIStep,
} from '@/lib/ui/character/ai-import';

import { postEventStream } from '../../../data/event-stream';
import { injectConnectionProfiles } from '../../../data/profiles';
import { ToastService } from '../../../ui/toast.service';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  isDefault?: boolean;
}

/** What `import-execute` answered. */
export interface SummonedImport {
  success: boolean;
  importedCount: number;
  warnings: string[];
  importedCharacterIds: string[];
}

/** One event of the `ai-import-stream` answer. */
interface SummonEvent {
  type?: string;
  note?: SourceNote;
  step?: AIImportStepName;
  snippet?: string;
  error?: string;
  result?: QuilltapExport;
  stepResults?: Record<string, unknown>;
  errors?: Record<string, string>;
}

const NOT_BEGUN: AIImportGenerationState = {
  generating: false,
  steps: INITIAL_STEPS,
  result: null,
  stepResults: null,
  errors: {},
  sourceNotes: [],
  resultNotes: [],
};
const NO_PROFILES: ProfileRow[] = [];

/**
 * Summon From Lore's state: the source material, the settings, the run and the
 * import. Provided by `qt-summon-wizard`, whose steps inject it. Destroying the
 * wizard stops a run under way, so a closed dialog leaves no LLM steps going
 * (#253).
 *
 * An import that fails says so in `error`, which the review shows
 * (`v5-0-cutover.md` §9, L12).
 */
@Injectable()
export class SummonStore {
  private readonly toasts = inject(ToastService);

  readonly step = signal<WizardUIStep>(1);

  readonly files = signal<UploadedSourceFile[]>([]);
  readonly text = signal('');
  readonly uploading = signal(false);
  readonly uploadError = signal<string | null>(null);

  private readonly profilesQuery = injectConnectionProfiles<ProfileRow>();
  readonly profiles = computed(() => this.profilesQuery.data() ?? NO_PROFILES);
  readonly loadingProfiles = this.profilesQuery.isLoading;
  readonly pickedProfileId = signal('');
  /** Until one is picked, the default profile (else the first) is in force. */
  readonly profileId = computed(() => this.pickedProfileId() || pickProfileId(this.profiles(), { lastResort: 'first' }) || '');
  readonly includeMemories = signal(true);
  readonly includeChats = signal(false);

  readonly generation = signal<AIImportGenerationState>(NOT_BEGUN);
  private readonly actionError = signal<string | null>(null);
  readonly error = computed(
    () => this.actionError() ?? (this.profilesQuery.isError() ? 'Failed to load connection profiles' : null),
  );

  readonly importing = signal(false);
  readonly imported = signal<SummonedImport | null>(null);

  private controller: AbortController | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.controller?.abort());
  }

  readonly hasMaterial = computed(() => this.files().length > 0 || this.text().trim().length > 0);
  /** There is material, or a character drawn from it, that closing would lose. */
  readonly dirty = computed(() => !this.imported()?.success && (this.hasMaterial() || this.generation().result !== null));

  readonly canProceed = computed(() => {
    switch (this.step()) {
      case 1:
        return this.hasMaterial();
      case 2:
        return !!this.profileId();
      case 3:
        return !this.generation().generating;
      case 4:
        return !!this.generation().result;
    }
  });

  move(by: 1 | -1): void {
    const next = this.step() + by;
    if (next < 1 || next > 4) return;
    this.step.set(next as WizardUIStep);
    this.actionError.set(null);
  }

  async upload(files: readonly File[]): Promise<void> {
    this.uploading.set(true);
    this.uploadError.set(null);
    // One that will not go up does not keep the others from it (#811).
    const refused: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      try {
        const { data } = await apiFetch<FileUploadedResponse>('/api/v1/files?action=upload', { method: 'POST', body: form });
        this.files.update((now) => now.concat({ id: data.id, name: file.name, size: file.size }));
      } catch (error) {
        const nameless = `Failed to upload ${file.name}`;
        const reason = apiErrorMessage(error, nameless);
        refused.push(reason === nameless ? nameless : `${nameless}: ${reason}`);
        console.error('Summon From Lore: a source file did not upload', { error: reason });
      }
    }
    if (refused.length > 0) this.uploadError.set(refused.join('\n'));
    this.uploading.set(false);
  }

  removeFile(id: string): void {
    this.files.update((now) => now.filter((file) => file.id !== id));
  }

  async generate(): Promise<void> {
    this.generation.update((now) => ({ ...now, generating: true, steps: INITIAL_STEPS, errors: {}, sourceNotes: [] }));
    this.actionError.set(null);
    this.step.set(3);

    this.controller?.abort();
    const own = new AbortController();
    this.controller = own;
    let finished = false;
    try {
      await postEventStream<SummonEvent>(
        '/api/v1/system/tools?action=ai-import-stream',
        {
          body: {
            profileId: this.profileId(),
            sourceFileIds: this.files().map((file) => file.id),
            sourceText: this.text(),
            includeMemories: this.includeMemories(),
            includeChats: this.includeChats(),
          },
          signal: own.signal,
          failure: 'Generation failed',
        },
        (event) => {
          if (own.signal.aborted) return;
          finished ||= event.type === 'done';
          this.hear(event);
        },
      );
      if (!finished) this.fail('The generation ended before it finished — do try again.');
    } catch (error) {
      // Closed, swept away or begun again: nothing to report.
      if (own.signal.aborted) return;
      this.fail(getErrorMessage(error, 'Generation failed'));
    } finally {
      if (this.controller === own) this.controller = null;
    }
  }

  private fail(message: string): void {
    this.actionError.set(message);
    this.generation.update((now) => ({ ...now, generating: false }));
    console.error('AI Import generation failed', { error: message });
  }

  private hear(event: SummonEvent): void {
    const { step } = event;
    const mark = (progress: StepProgress) => {
      if (step) this.generation.update((now) => ({ ...now, steps: { ...now.steps, [step]: progress } }));
    };
    switch (event.type) {
      case 'source_note':
        if (event.note) {
          const { note } = event;
          this.generation.update((now) => ({ ...now, sourceNotes: [...now.sourceNotes, note] }));
        }
        return;
      case 'step_start':
        return mark({ status: 'in_progress' });
      case 'step_complete':
        return mark({ status: 'complete', snippet: event.snippet });
      case 'step_error':
        mark({ status: 'error', error: event.error });
        if (step) this.generation.update((now) => ({ ...now, errors: { ...now.errors, [step]: event.error || 'Step failed' } }));
        return;
      case 'done':
        this.generation.update((now) => ({
          ...now,
          generating: false,
          result: event.result || now.result,
          stepResults: event.stepResults || now.stepResults,
          errors: event.errors || now.errors,
          resultNotes: event.result ? [...now.sourceNotes] : now.resultNotes,
        }));
        if (event.result) this.step.set(4);
        if (event.error) this.actionError.set(event.error);
    }
  }

  /** Bring the generated character in, always as a new one. Null when it could not be. */
  async import(): Promise<SummonedImport | null> {
    const exportData = this.generation().result;
    if (!exportData || this.importing()) return null;
    this.importing.set(true);
    this.actionError.set(null);
    try {
      const answer = await apiFetch<{ success?: boolean; imported?: unknown; warnings?: string[]; importedCharacterIds?: string[] }>(
        '/api/v1/system/tools?action=import-execute',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ exportData, options: { conflictStrategy: 'duplicate', importMemories: true } }),
        },
      );
      const result: SummonedImport = {
        success: !!answer.success,
        importedCount: totalImportedCount(answer.imported),
        warnings: answer.warnings ?? [],
        importedCharacterIds: answer.importedCharacterIds ?? [],
      };
      this.imported.set(result);
      if (!result.success) this.actionError.set(['Import failed', ...result.warnings].join('. '));
      return result;
    } catch (error) {
      this.actionError.set(apiErrorMessage(error, 'Import failed'));
      return null;
    } finally {
      this.importing.set(false);
    }
  }

  /** Save the generated character as a `.qtap` file, which Quilltap's own import reads. */
  async export(name: string | undefined): Promise<void> {
    const { result } = this.generation();
    if (!result) return;
    try {
      const file = new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' });
      await triggerDownload(file, `${qtapFilenameStem(name)}.qtap`);
    } catch (error) {
      console.error('AI Import export failed', { error: getErrorMessage(error) });
      this.toasts.error('The .qtap file could not be written — do try again.');
    }
  }

  /** Sweep everything away and begin again. */
  reset(): void {
    this.controller?.abort();
    this.controller = null;
    this.step.set(1);
    this.files.set([]);
    this.text.set('');
    this.uploadError.set(null);
    this.generation.set(NOT_BEGUN);
    this.actionError.set(null);
    this.imported.set(null);
  }

  /** Back to the material, which is kept with the last result; the next run reads all of it. */
  addMore(): void {
    this.step.set(1);
    this.actionError.set(null);
    this.imported.set(null);
  }
}
