import { computed, inject, signal, type Signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import {
  convertCompleteMessage,
  convertDocumentStore,
  createDocumentStore,
  deconvertCompleteMessage,
  deconvertDocumentStore,
  deleteDocumentStore,
  scanCompleteMessage,
  scanDocumentStore,
  updateDocumentStore,
  type CreateDocumentStoreData,
  type DocumentStore,
  type UpdateDocumentStoreData,
} from '@/lib/library/document-stores';
import { fetchDocumentStore, type DocumentStoreRecord } from '@/lib/library/source';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { queryKeysForTopic } from '@/lib/realtime/topic-map';

import { injectDocumentStores, type DocumentStoresResponse } from '../../data/document-stores';
import { injectLoadFailure } from '../../ui/load-failure';
import { ToastService } from '../../ui/toast.service';

const NO_STORES: DocumentStore[] = [];

/**
 * After an edit that may have frozen or unfrozen a store: what every other window
 * reads again when the server tells it of the change (`mountPoints`).
 */
async function refreshStoreChoices(queryClient: QueryClient, data: UpdateDocumentStoreData): Promise<void> {
  if (data.enabled === undefined) return;
  await Promise.all(queryKeysForTopic('mountPoints').map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

/** The Scriptorium's store list and its writes. Each write says how it went and answers whether it landed. */
export interface ScriptoriumStores {
  stores: Signal<DocumentStore[]>;
  loading: Signal<boolean>;
  error: Signal<string | null>;
  /** Re-read the list in place. */
  refresh: () => Promise<void>;
  createStore: (data: CreateDocumentStoreData) => Promise<boolean>;
  updateStore: (id: string, data: UpdateDocumentStoreData) => Promise<boolean>;
  deleteStore: (id: string) => Promise<boolean>;
  scanStore: (id: string) => Promise<boolean>;
  convertStore: (id: string) => Promise<boolean>;
  deconvertStore: (id: string, targetPath: string) => Promise<boolean>;
}

/**
 * The list is the shared read, so the `mountPoints` realtime topic refreshes it;
 * the writes edit the cached entry for their optimistic status, then invalidate
 * it. Call it in an injection context.
 */
export function injectScriptoriumStores(): ScriptoriumStores {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const query = injectDocumentStores<DocumentStore>();

  /** Edit the cached list in place (an optimistic status, a row the server returned). */
  const setStores = (update: (previous: DocumentStore[]) => DocumentStore[]): void => {
    queryClient.setQueryData<DocumentStoresResponse<DocumentStore>>(
      queryKeys.mountPoints.list(),
      (previous) => previous && { ...previous, mountPoints: update(previous.mountPoints ?? []) },
    );
  };
  const patchStore = (id: string, fields: Partial<DocumentStore>): void =>
    setStores((previous) => previous.map((store) => (store.id === id ? { ...store, ...fields } : store)));

  /** Re-read every store list and, given an id, that store's own reads. */
  const refresh = async (id?: string): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.lists }),
      id ? queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.store(id) }) : undefined,
    ]);
  };

  /** One write: `work` lands it and says so; a refusal is said in the server's words, and `failed` marks the card. */
  const attempt = async (
    verb: string,
    storeId: string | undefined,
    fallback: string,
    work: () => Promise<void>,
    failed?: (message: string) => void,
  ): Promise<boolean> => {
    try {
      await work();
      return true;
    } catch (err) {
      const message = apiErrorMessage(err, fallback);
      console.error(`injectScriptoriumStores: ${verb} error`, { error: message, storeId });
      toasts.error(message);
      failed?.(message);
      return false;
    }
  };

  return {
    stores: computed(() => query.data() ?? NO_STORES),
    loading: query.isPending,
    error: injectLoadFailure(query, 'The list of document stores', 'Failed to fetch document stores'),
    refresh: () => refresh(),

    createStore: (data) =>
      attempt('create', undefined, 'Failed to create document store', async () => {
        const result = await createDocumentStore(data);
        await refresh();
        if (result.warning) toasts.error(result.warning);
        else toasts.success('Document store created successfully!');
      }),

    updateStore: (id, data) =>
      attempt('update', id, 'Failed to update document store', async () => {
        const result = await updateDocumentStore(id, data);
        setStores((previous) => previous.map((store) => (store.id === id ? { ...store, ...result.mountPoint } : store)));
        await Promise.all([refresh(id), refreshStoreChoices(queryClient, data)]);
        toasts.success('Document store updated successfully!');
      }),

    deleteStore: (id) =>
      attempt('delete', id, 'Failed to delete document store', async () => {
        const result = await deleteDocumentStore(id);
        setStores((previous) => previous.filter((store) => store.id !== id));
        await queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all });
        if (result.warning) toasts.error(result.warning);
        else toasts.success('Document store deleted successfully!');
      }),

    scanStore: (id) =>
      attempt(
        'scan',
        id,
        'Failed to scan document store',
        async () => {
          patchStore(id, { scanStatus: 'scanning' });
          const result = await scanDocumentStore(id);
          // Re-read the store for its updated counts.
          await refresh(id);
          toasts.success(scanCompleteMessage(result));
          if (result.embeddingJobsEnqueued > 0) notifyQueueChange();
        },
        () => patchStore(id, { scanStatus: 'error' }),
      ),

    convertStore: (id) =>
      attempt(
        'convert',
        id,
        'Failed to convert document store',
        async () => {
          // Marked at once, so the card's other buttons wait while the request is in flight.
          patchStore(id, { conversionStatus: 'converting', conversionError: null });
          const result = await convertDocumentStore(id);
          await refresh(id);
          toasts.success(convertCompleteMessage(result));
        },
        (message) => patchStore(id, { conversionStatus: 'error', conversionError: message }),
      ),

    deconvertStore: (id, targetPath) =>
      attempt(
        'deconvert',
        id,
        'Failed to deconvert document store',
        async () => {
          patchStore(id, { conversionStatus: 'deconverting', conversionError: null });
          const result = await deconvertDocumentStore(id, targetPath);
          await refresh(id);
          toasts.success(deconvertCompleteMessage(result.deconvertResult, targetPath));
        },
        (message) => patchStore(id, { conversionStatus: 'error', conversionError: message }),
      ),
  };
}

export interface DocumentStoreDetailState {
  store: Signal<DocumentStoreRecord | null>;
  loading: Signal<boolean>;
  error: Signal<string | null>;
  scanning: Signal<boolean>;
  /** Re-read the record and its listing in place. */
  refresh: () => Promise<void>;
  updateStore: (data: UpdateDocumentStoreData) => Promise<boolean>;
  scanStore: () => Promise<void>;
}

/**
 * One store's record, its edit and its scan. The record is the query the store's
 * file browser reads too, so the `mountPoints` realtime topic keeps the page's
 * counts current as files come and go. Call it in an injection context.
 */
export function injectDocumentStoreDetail(storeId: () => string): DocumentStoreDetailState {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  const scanning = signal(false);

  const query = injectQuery(() => {
    const id = storeId();
    return {
      queryKey: queryKeys.mountPoints.detail(id),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) => fetchDocumentStore(id, abort),
    };
  });

  const refresh = async (): Promise<void> => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.store(storeId()) }),
      queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.lists }),
    ]);
  };

  return {
    store: computed(() => query.data() ?? null),
    loading: query.isLoading,
    error: injectLoadFailure(query, 'The document store', 'Failed to fetch document store'),
    scanning: scanning.asReadonly(),
    refresh,
    updateStore: async (data) => {
      try {
        await updateDocumentStore<DocumentStoreRecord>(storeId(), data);
        await Promise.all([refresh(), refreshStoreChoices(queryClient, data)]);
        toasts.success('Document store updated successfully!');
        return true;
      } catch (err) {
        toasts.error(apiErrorMessage(err, 'Failed to update document store'));
        return false;
      }
    },
    scanStore: async () => {
      scanning.set(true);
      try {
        const result = await scanDocumentStore(storeId());
        await refresh();
        toasts.success(scanCompleteMessage(result));
        if (result.embeddingJobsEnqueued > 0) notifyQueueChange();
      } catch (err) {
        toasts.error(apiErrorMessage(err, 'Failed to scan document store'));
        await refresh();
      } finally {
        scanning.set(false);
      }
    },
  };
}
