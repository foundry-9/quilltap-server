import { DestroyRef, Injectable, inject, signal } from '@angular/core';

import type { FrameOf } from '@/lib/chat/stream-frame-schema';
import { resolveToolResultErrorText, type PendingToolCall, type StreamingToolBatch } from '@/lib/ui/salon/stream-helpers';

import { ToastService } from '../../ui/toast.service';

/** The notice above the composer about a tool that is running or has just run. */
export interface ToolExecutionStatus {
  tool: string;
  status: 'pending' | 'success' | 'error';
  message: string;
}

/** How long a settled notice stays before it goes of itself. */
export const TOOL_STATUS_DISMISS_MS = 6000;

/** Told of each tool result as it lands, so a pane can follow what a character did to it. */
export type ToolResultListener = (name: string, success: boolean, result: unknown) => void;

/**
 * The tool calls of the turn being streamed, batched by where in the prose
 * each fired, and the notice above the composer. The ports of
 * `useStreamingToolBatches` and `useToolExecutionStatus`.
 */
@Injectable()
export class LiveTools {
  private readonly toasts = inject(ToastService);
  readonly batches = signal<StreamingToolBatch[]>([]);
  readonly status = signal<ToolExecutionStatus | null>(null);
  private readonly listeners = new Set<ToolResultListener>();
  private sequence = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTimer());
  }

  /** Listen for tool results (Document Mode follows the files a character changes). Returns the unsubscribe. */
  onResult(listener: ToolResultListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  detected(frame: FrameOf<'toolsDetected'>, offset: number): void {
    const batch = this.sequence++;
    const calls: PendingToolCall[] = frame.names.map((name, index) => ({
      id: `tool-${batch}-${index}`,
      name,
      status: 'pending',
      arguments: frame.arguments[index],
    }));
    this.batches.update((all) => [...all, { offset, calls }]);
    if (frame.names.includes('generate_image')) {
      this.publish({ tool: 'generate_image', status: 'pending', message: `Generating image...` });
    }
  }

  /** Mark a result on the newest batch, and do what the tool asks of the page. */
  settled(frame: FrameOf<'toolResult'>): void {
    const { index, name, success, error, result } = frame;
    const fields: { navigationUrl?: unknown; images?: unknown } =
      typeof result === 'object' && result !== null ? result : {};
    this.batches.update((all) => {
      const last = all.at(-1);
      if (!last) return all;
      const calls = last.calls.map((call, at) =>
        (index === undefined ? call.name === name : at === index)
          ? { ...call, status: success ? ('success' as const) : ('error' as const), result }
          : call,
      );
      return [...all.slice(0, -1), { ...last, calls }];
    });

    if (name === 'generate_image') {
      if (success) {
        const count = (Array.isArray(fields.images) && fields.images.length) || 1;
        const images = `image${count > 1 ? 's' : ''}`;
        this.publish({ tool: name, status: 'success', message: `Successfully generated ${count} ${images}!` });
        this.toasts.success(`Image generation complete! ${count} ${images} generated.`);
      } else {
        const detail = resolveToolResultErrorText({ result, error });
        this.publish({ tool: name, status: 'error', message: detail || 'Failed to generate image' });
        this.toasts.error(`Image generation failed: ${detail || 'Unknown error'}`);
      }
    }
    for (const listener of this.listeners) listener(name, success, result);
  }

  clearBatches(): void {
    this.batches.set([]);
  }

  /** Raise the notice. A pending one stays until it settles or the turn ends; a settled one goes of itself. */
  publish(status: ToolExecutionStatus): void {
    this.stopTimer();
    this.status.set(status);
    if (status.status === 'pending') return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.status.set(null);
    }, TOOL_STATUS_DISMISS_MS);
  }

  dismissStatus(): void {
    this.stopTimer();
    this.status.set(null);
  }

  /** At a turn's end: a notice whose result never came goes; a settled one keeps its count. */
  clearPendingStatus(): void {
    this.status.update((status) => (status?.status === 'pending' ? null : status));
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
