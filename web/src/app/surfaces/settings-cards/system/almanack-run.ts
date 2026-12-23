import { Injectable, inject, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { clientUuid } from '@/lib/utils/client-uuid';

import { parseAgentSseLine, splitSseBuffer } from '../../../data/frame-stream';
import { ToastService } from '../../../ui/toast.service';

/** A report with its text, as the dialog shows one. */
export interface ShownReport {
  id: string;
  filename: string;
  content: string;
}

interface AlmanackState {
  running: boolean;
  startedAt: number | null;
  /** The phase the server has reached, and what it calls it. */
  currentPhase: string | null;
  phaseLabel: string | null;
  /** The last run's failure, until the next begins. */
  error: string | null;
  /** A finished report no card has shown yet. */
  finished: ShownReport | null;
}

const IDLE: AlmanackState = {
  running: false,
  startedAt: null,
  currentPhase: null,
  phaseLabel: null,
  error: null,
  finished: null,
};

/**
 * One Almanack run per page, apart from any card (#325). The card's body goes
 * when it is folded, so the run, the phase it has reached and its report are
 * kept here: a card that opens mid-run draws the same bar, and a report that
 * finished with no card open is shown by the next to open. The port of the
 * module-level store in `components/tools/capabilities-report-card.tsx`.
 *
 * The POST answers with the whole report; its phases arrive meanwhile on a
 * second stream, joined by an id made here.
 */
@Injectable({ providedIn: 'root' })
export class AlmanackRun {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly current = signal<AlmanackState>(IDLE);

  readonly state = this.current.asReadonly();

  /** Forget the finished report: it has been read. */
  dismissFinished(): void {
    this.patch({ finished: null });
  }

  /** Begin a run, unless one is under way. Resolves when it settles. */
  async start(): Promise<void> {
    if (this.current().running) return;
    const progressId = clientUuid();
    const controller = new AbortController();
    this.current.set({ ...IDLE, running: true, startedAt: Date.now() });

    // Opened before the POST, so the bar is right from the first phase.
    void this.follow(progressId, controller.signal);

    try {
      const report = await apiFetch<{ reportId: string; filename: string; content: string }>(
        '/api/v1/system/tools?action=capabilities-report-generate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ progressId }),
        },
      );
      this.toasts.success('The Almanack has been bound');
      this.patch({ finished: { id: report.reportId, filename: report.filename, content: report.content } });
    } catch (error) {
      const message = apiErrorMessage(error, 'The Almanack could not be compiled');
      this.patch({ error: message });
      this.toasts.error(message);
    } finally {
      controller.abort();
      this.patch({ running: false, startedAt: null, currentPhase: null, phaseLabel: null });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.capabilitiesReports });
    }
  }

  /** Read the phases until the stream closes or the run settles. What fails here is left: the POST decides. */
  private async follow(progressId: string, signal: AbortSignal): Promise<void> {
    try {
      const response = await fetch(
        `/api/v1/system/tools?action=capabilities-report-progress&id=${encodeURIComponent(progressId)}`,
        { signal, headers: { Accept: 'text/event-stream' } },
      );
      if (!response.ok || !response.body) return;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let rest = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        const split = splitSseBuffer(rest, decoder.decode(value, { stream: true }));
        rest = split.rest;
        for (const line of split.lines) this.hear(line);
      }
    } catch {
      // Aborted, because the run settled, or a passing network error.
    }
  }

  private hear(line: string): void {
    const event = parseAgentSseLine(line) as { kind?: string; key?: string; label?: string } | null;
    if (!event || !this.current().running) return;
    if (event.kind === 'phase' && event.key) {
      this.patch({ currentPhase: event.key, phaseLabel: event.label ?? null });
    } else if (event.kind === 'done' || event.kind === 'error') {
      this.patch({ currentPhase: null, phaseLabel: null });
    }
  }

  private patch(change: Partial<AlmanackState>): void {
    this.current.update((state) => ({ ...state, ...change }));
  }
}
