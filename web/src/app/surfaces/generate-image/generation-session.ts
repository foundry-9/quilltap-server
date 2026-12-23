import { DestroyRef, computed, inject, signal } from '@angular/core';

import {
  answeredChange,
  attemptInput,
  changeAttempt,
  chosenPictureGroups,
  refusedChange,
  stageChange,
  startedAttempt,
  toggledSelection,
  type GenerationAttempt,
  type GenerationRequest,
} from '@/lib/ui/image-generation/attempts';
import {
  generationFailureOf,
  readGenerateProgress,
  requestImageGeneration,
  type KeptPictureGroup,
} from '@/lib/ui/image-generation/requests';
import { clientUuid } from '@/lib/utils/client-uuid';

/**
 * A generating session (#593, #595): every press of Generate becomes an
 * attempt, kept for as long as the surface is open, newest first. The port of
 * `useGenerationSession` (`components/images/generator/use-generation-session.ts`).
 *
 * An attempt records what was asked, its live stage while it runs (from the
 * progress side channel), and how it ended: the pictures and the prompt
 * actually sent, or the failure record the server answered. Pictures can be
 * ticked, to be kept. Made with {@link injectGenerationSession}, by the surface
 * that owns it, so a dialog's footer can read the ticked pictures.
 */
export class GenerationSession {
  private readonly list = signal<readonly GenerationAttempt[]>([]);
  private readonly ticked = signal<ReadonlySet<string>>(new Set());
  /** Readers still open when the surface goes away are closed with it. */
  private readonly readers = new Set<AbortController>();

  readonly attempts = this.list.asReadonly();
  /** True while an attempt is running. */
  readonly isRunning = computed(() => this.list().some((attempt) => attempt.status === 'running'));
  /** The ids of the pictures ticked. */
  readonly selected = this.ticked.asReadonly();

  async generate(request: GenerationRequest): Promise<void> {
    const id = clientUuid();
    this.list.update((attempts) => [startedAttempt(request, id, Date.now()), ...attempts]);

    // The reader opens before the POST, so the first stage is not missed.
    const controller = new AbortController();
    this.readers.add(controller);
    void readGenerateProgress(id, controller.signal, (event) =>
      this.patch(id, (attempt) => stageChange(attempt, event, Date.now())),
    );

    try {
      const response = await requestImageGeneration(request.profileId, attemptInput(request, id));
      this.patch(id, (attempt) => answeredChange(attempt, response, Date.now()));
    } catch (error) {
      this.patch(id, (attempt) => refusedChange(attempt, error, generationFailureOf(error), Date.now()));
    } finally {
      controller.abort();
      this.readers.delete(controller);
    }
  }

  toggleSelected(imageId: string): void {
    this.ticked.update((selected) => toggledSelection(selected, imageId));
  }

  clearSelection(): void {
    this.ticked.set(new Set());
  }

  /** The ticked pictures, grouped by the attempt (and so the prompt) they came from. */
  chosenGroups(): KeptPictureGroup[] {
    return chosenPictureGroups(this.list(), this.ticked());
  }

  /** Stop listening for stages: the surface is going away. */
  close(): void {
    for (const controller of this.readers) controller.abort();
    this.readers.clear();
  }

  private patch(id: string, change: (attempt: GenerationAttempt) => Partial<GenerationAttempt>): void {
    this.list.update((attempts) => changeAttempt(attempts, id, change));
  }
}

/**
 * The state of one surface's session. A surface that is closed and opened
 * again starts a new one; the pictures of the old one are already stored.
 * Call it in an injection context.
 */
export function injectGenerationSession(): GenerationSession {
  const session = new GenerationSession();
  inject(DestroyRef).onDestroy(() => session.close());
  return session;
}
