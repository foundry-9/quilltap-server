import { signal, type Signal, type WritableSignal } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';

import { injectInvalidateProfileLists } from '../../../data/profiles';
import { asyncOperation } from '../../../ui/async-operation';

/** Test, switch on and delete-with-confirm for the keys one view lists. */
export interface ApiKeyActions {
  readonly testingKeyId: Signal<string | null>;
  /** The key being switched on. */
  readonly switchingKeyId: Signal<string | null>;
  /** The latest line of a test, or of a switch that failed, by its key. */
  readonly testResults: Signal<Record<string, string | undefined>>;
  readonly deleteConfirmId: WritableSignal<string | null>;
  readonly deleting: Signal<boolean>;
  readonly deleteError: Signal<string | null>;
  test: (id: string) => Promise<void>;
  /** Switch a key on that was switched off, and refresh every list that shows keys. */
  switchOn: (id: string) => Promise<void>;
  /** Delete the key being confirmed, and refresh every list that shows keys. */
  deleteConfirmed: () => Promise<void>;
}

/**
 * The actions an API key row offers, stated once for both surfaces that list
 * keys, the API Keys card (By kind) and the per-provider cards (By provider).
 * Each surface owns its own confirm target and test results. Call it in an
 * injection context.
 */
export function injectApiKeyActions(): ApiKeyActions {
  const invalidate = injectInvalidateProfileLists();
  const testingKeyId = signal<string | null>(null);
  const testResults = signal<Record<string, string | undefined>>({});
  const deleteConfirmId = signal<string | null>(null);
  const deleteKey = asyncOperation<true>();
  const switchingKeyId = signal<string | null>(null);
  const switchKey = asyncOperation<true>();
  const testKey = asyncOperation<{ valid: boolean; error?: string }>();

  return {
    testingKeyId,
    switchingKeyId,
    testResults,
    deleteConfirmId,
    deleting: deleteKey.loading,
    deleteError: deleteKey.error,

    test: async (id) => {
      testingKeyId.set(id);
      testResults.set({});
      const result = await testKey.execute(async () => {
        const response = await fetchJson<{ valid: boolean; error?: string }>(`/api/v1/api-keys/${id}?action=test`, {
          method: 'POST',
        });
        if (!response.ok) throw new Error(response.error || 'Failed to test API key');
        return response.data || { valid: false };
      });
      if (!result) console.error('API key test connection failed', { id });
      testResults.set({
        [id]: !result ? 'Connection failed' : result.valid ? '✓ Key is valid' : `✗ ${result.error || 'Key is invalid'}`,
      });
      testingKeyId.set(null);
    },

    switchOn: async (id) => {
      switchingKeyId.set(id);
      testResults.set({});
      const switched = await switchKey.execute(async () => {
        const response = await fetchJson(`/api/v1/api-keys/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ isActive: true }),
        });
        if (!response.ok) throw new Error(response.error || 'Failed to switch the key on');
        return true;
      });
      if (switched) await invalidate('apiKeys', 'connectionProfiles', 'imageProfiles', 'embeddingProfiles');
      else testResults.set({ [id]: `✗ ${switchKey.error() ?? 'Failed to switch the key on'}` });
      switchingKeyId.set(null);
    },

    deleteConfirmed: async () => {
      const id = deleteConfirmId();
      if (!id) return;
      const deleted = await deleteKey.execute(async () => {
        const response = await fetchJson(`/api/v1/api-keys/${id}`, { method: 'DELETE' });
        if (!response.ok) throw new Error(response.error || 'Failed to delete API key');
        return true;
      });
      if (!deleted) return;
      deleteConfirmId.set(null);
      await invalidate('apiKeys');
    },
  };
}
