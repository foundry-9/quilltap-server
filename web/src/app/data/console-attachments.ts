/**
 * A console composer's pending attachments.
 *
 * Files picked, pasted or dropped are uploaded at once (`?action=upload` on
 * the console's collection route) and shown as chips; removing a chip
 * discards the upload (`?action=discard-upload`). Sending hands the finished
 * uploads' ids to the message and takes those chips away without discarding;
 * a file added while the message was on its way waits for the next one.
 */

import { DestroyRef, computed, inject, signal, type Signal } from '@angular/core';

import { readPicturePreview } from '@/lib/console-engine/picture-preview';
import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';

/** One attachment waiting in the composer. */
export interface PendingConsoleAttachment {
  /** Client key (stable across the upload). */
  key: string;
  filename: string;
  mimeType: string;
  size: number;
  /** A data URL for a picture's thumbnail, once read; null for any other file, or a picture too large to preview. */
  previewUrl: string | null;
  status: 'uploading' | 'ready' | 'error';
  /** The stored attachment's id (mount-file link id) once uploaded. */
  id: string | null;
  error: string | null;
}

interface UploadResponse {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
}

export interface ConsoleAttachments {
  readonly pending: Signal<readonly PendingConsoleAttachment[]>;
  /** True while any upload is in flight. */
  readonly uploading: Signal<boolean>;
  /** Ids of the finished uploads, in order. */
  readonly readyIds: Signal<string[]>;
  /** Upload files (picked, pasted or dropped). */
  addFiles(files: readonly File[]): void;
  /** Remove a chip, discarding its upload; one still under way is discarded when it lands. */
  remove(key: string): void;
  /** Take away the chips of the uploads a message was sent with (they belong to it now), and no others. */
  clearAfterSend(sentIds: readonly string[]): void;
}

let keyCounter = 0;

/** `apiBase` is the console's collection route. Call it in an injection context. */
export function injectConsoleAttachments(apiBase: string): ConsoleAttachments {
  const pending = signal<readonly PendingConsoleAttachment[]>([]);

  const patch = (key: string, part: Partial<PendingConsoleAttachment>): void =>
    pending.update((chips) => chips.map((chip) => (chip.key === key ? { ...chip, ...part } : chip)));
  /** Chips removed while their upload was under way, to be discarded when it lands. */
  const removedWhileUploading = new Set<string>();
  /** What lets each thumbnail's reading go, by chip. */
  const readings = new Map<string, () => void>();
  const releasePreview = (key: string): void => {
    readings.get(key)?.();
    readings.delete(key);
  };
  inject(DestroyRef).onDestroy(() => [...readings.keys()].forEach(releasePreview));

  const upload = async (key: string, file: File): Promise<void> => {
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const stored = await apiFetch<UploadResponse>(`${apiBase}?action=upload`, { method: 'POST', body: form });
      if (removedWhileUploading.delete(key)) {
        void discard(stored.id);
        return;
      }
      patch(key, { status: 'ready', id: stored.id, filename: stored.filename, mimeType: stored.mimeType, size: stored.size });
    } catch (error) {
      removedWhileUploading.delete(key);
      patch(key, { status: 'error', error: getErrorMessage(error, 'Upload failed') });
    }
  };
  const discard = async (fileId: string): Promise<void> => {
    try {
      await apiFetch<{ outcome: string }>(`${apiBase}?action=discard-upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileId }),
      });
    } catch (error) {
      console.error('Failed to discard Console upload', { error: getErrorMessage(error) });
    }
  };

  return {
    pending: pending.asReadonly(),
    uploading: computed(() => pending().some((chip) => chip.status === 'uploading')),
    readyIds: computed(() => pending().flatMap((chip) => (chip.status === 'ready' && chip.id ? [chip.id] : []))),
    addFiles: (files) => {
      const added = files.map((file) => ({ key: `att-${Date.now()}-${keyCounter++}`, file }));
      const chips = added.map(
        ({ key, file }): PendingConsoleAttachment => ({
          key,
          filename: file.name || 'pasted image',
          mimeType: file.type || 'application/octet-stream',
          size: file.size,
          previewUrl: null,
          status: 'uploading',
          id: null,
          error: null,
        }),
      );
      pending.update((before) => [...before, ...chips]);
      for (const { key, file } of added) {
        readings.set(key, readPicturePreview(file, (previewUrl) => patch(key, { previewUrl })));
        void upload(key, file);
      }
    },
    remove: (key) => {
      const chip = pending().find((candidate) => candidate.key === key);
      if (!chip) return;
      releasePreview(key);
      if (chip.id) void discard(chip.id);
      else if (chip.status === 'uploading') removedWhileUploading.add(key);
      pending.update((chips) => chips.filter((candidate) => candidate.key !== key));
    },
    clearAfterSend: (sentIds) => {
      const wasSent = (chip: PendingConsoleAttachment): boolean => chip.id !== null && sentIds.includes(chip.id);
      for (const chip of pending()) if (wasSent(chip)) releasePreview(chip.key);
      pending.update((chips) => chips.filter((chip) => !wasSent(chip)));
    },
  };
}
