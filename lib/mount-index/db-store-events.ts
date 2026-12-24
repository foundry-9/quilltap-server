/**
 * Database-backed Document Store Events
 *
 * For mount points with mountType === 'database' there is no filesystem to
 * watch. Instead, every mutation performed through `database-store.ts`
 * emits an event here, and the mount watcher (and anything else that needs
 * to react to content changes — search re-index, UI live-refresh) subscribes
 * to those events. This module is the moral equivalent of the recursive
 * filesystem watcher (`lib/files/recursive-watcher.ts`) for
 * filesystem-backed stores.
 *
 * Events:
 *   'document-written'   — A DB-backed document was created or updated.
 *   'document-deleted'   — A DB-backed document was removed.
 *   'document-moved'     — A DB-backed document was renamed.
 *
 * Each event payload includes the mountPointId and the affected relativePath
 * (or from/to paths for moves). Subscribers are expected to be cheap and
 * idempotent — the watcher debounces its own embedding-scheduler calls, so
 * firing the same event twice in rapid succession is safe.
 *
 * The emitter is a {@link processSingleton}: this module can be evaluated more
 * than once in a process, and a plain module-level emitter gave each copy its
 * own listeners, so a delete made through an API route reached no listener (the watcher
 * subscribes from the startup bundle) and the store's stats were never
 * refreshed (bug 235's shape).
 */

import { EventEmitter } from 'events';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { processSingleton } from '@/lib/utils/process-singleton';
import { publishMountChange } from './realtime';

const logger = createServiceLogger('MountIndex:DbStoreEvents');

export interface DocumentWrittenEvent {
  mountPointId: string;
  relativePath: string;
}

export interface DocumentDeletedEvent {
  mountPointId: string;
  relativePath: string;
}

export interface DocumentMovedEvent {
  mountPointId: string;
  fromRelativePath: string;
  toRelativePath: string;
}

type EventMap = {
  'document-written': [DocumentWrittenEvent];
  'document-deleted': [DocumentDeletedEvent];
  'document-moved': [DocumentMovedEvent];
};

class TypedEmitter extends EventEmitter {
  override emit<K extends keyof EventMap>(event: K, ...args: EventMap[K]): boolean {
    return super.emit(event, ...args);
  }
  override on<K extends keyof EventMap>(event: K, listener: (...args: EventMap[K]) => void): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }
  override off<K extends keyof EventMap>(event: K, listener: (...args: EventMap[K]) => void): this {
    return super.off(event, listener as (...args: unknown[]) => void);
  }
}

const emitter = processSingleton('mount-index.dbStoreEvents.emitter', () => {
  const created = new TypedEmitter();
  // The watcher subscribes permanently, plus potentially other listeners —
  // lift the default cap so Node doesn't warn.
  created.setMaxListeners(50);
  return created;
});

// Every change also tells open browsers that the store changed (the realtime
// hint carries no data; they re-read).
export function emitDocumentWritten(event: DocumentWrittenEvent): void {
  emitter.emit('document-written', event);
  publishMountChange(event.mountPointId);
}

export function emitDocumentDeleted(event: DocumentDeletedEvent): void {
  emitter.emit('document-deleted', event);
  publishMountChange(event.mountPointId);
}

export function emitDocumentMoved(event: DocumentMovedEvent): void {
  emitter.emit('document-moved', event);
  publishMountChange(event.mountPointId);
}

export function onDocumentWritten(listener: (event: DocumentWrittenEvent) => void): () => void {
  emitter.on('document-written', listener);
  return () => emitter.off('document-written', listener);
}

export function onDocumentDeleted(listener: (event: DocumentDeletedEvent) => void): () => void {
  emitter.on('document-deleted', listener);
  return () => emitter.off('document-deleted', listener);
}

export function onDocumentMoved(listener: (event: DocumentMovedEvent) => void): () => void {
  emitter.on('document-moved', listener);
  return () => emitter.off('document-moved', listener);
}
