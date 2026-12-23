import { computed, linkedSignal, signal, type Signal, type WritableSignal } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import { apiErrorMessage } from '@/lib/query/fetcher';
import type { AutoConfigureResult } from '@/lib/services/auto-configure.types';
import {
  outboundSamplingParameters,
  providerRequirements,
  withAutoConfiguration,
  type ApiKey,
  type ProfileFormData,
  type ProviderConfig,
} from '@/lib/ui/profiles/connection-form';
import { outboundApiKeyId, outboundBaseUrl } from '@/lib/ui/profiles/provider-facts';
import type { ProviderModelsResponse, ProviderModelsTarget, ProviderProbeInput } from '@/lib/ui/provider-models';

import { asyncOperation, type AsyncOperation } from '../../../ui/async-operation';
import type { ModelInfo } from '../../../ui/model-selector';
import { injectFetchProviderModels, injectProviderModels, injectProviderProbe } from '../provider-models';
import type { ProfileDraft } from './profile-draft';

/** The models the provider sent, and what it says of them. */
interface FetchedModels {
  ids: string[];
  withInfo: ModelInfo[];
  /** "Found 3 models", or null when nothing was fetched. */
  message: string | null;
}

const NOTHING_FETCHED: FetchedModels = { ids: [], withInfo: [], message: null };

function fetchedFrom(answer: Pick<ProviderModelsResponse, 'models' | 'modelsWithInfo'>): FetchedModels {
  return {
    ids: answer.models || [],
    withInfo: (answer.modelsWithInfo as ModelInfo[] | undefined) || [],
    message: `Found ${answer.models?.length || 0} models`,
  };
}

/** The connection editor's four probes, and what each last answered. */
export interface ConnectionProbes {
  readonly connectOp: AsyncOperation<string>;
  readonly fetchModelsOp: AsyncOperation<ProviderModelsResponse>;
  readonly testMessageOp: AsyncOperation<string>;
  readonly autoConfigureOp: AsyncOperation<AutoConfigureResult>;
  readonly connected: Signal<boolean>;
  readonly connectionMessage: Signal<string | null>;
  readonly models: WritableSignal<FetchedModels>;
  readonly modelsMessage: Signal<string | null>;
  readonly testMessageResult: Signal<string | null>;
  readonly autoConfigured: Signal<AutoConfigureResult | null>;
  connect: () => Promise<void>;
  fetchModels: () => Promise<void>;
  testMessage: () => Promise<void>;
  autoConfigure: () => Promise<void>;
}

/**
 * Connect, Fetch Models, Test Message and Auto-Configure for the draft as it
 * stands: the port of the operations of `useProfileForm`
 * (`components/settings/connection-profiles/hooks/useProfileForm.ts`) and the
 * handlers of `ConnectionProfileEditor`.
 *
 * Every probe sends only a key and an address the provider's fields could
 * show (`outboundApiKeyId`, `outboundBaseUrl`: Bugs 73 and 76). `editTarget`
 * is a stored profile's own provider, key and address: its models are fetched
 * as the editor opens, and a failure of that is silent (Fetch Models shows its
 * own). Call it in an injection context.
 */
export function connectionProbes(
  form: ProfileDraft<ProfileFormData>,
  providers: () => ProviderConfig[],
  apiKeys: () => ApiKey[],
  editTarget: () => ProviderModelsTarget | null,
): ConnectionProbes {
  const connectOp = asyncOperation<string>();
  const fetchModelsOp = asyncOperation<ProviderModelsResponse>();
  const testMessageOp = asyncOperation<string>();
  const autoConfigureOp = asyncOperation<AutoConfigureResult>();
  const requestModels = injectFetchProviderModels('chat');
  const probe = injectProviderProbe(() => 'chat');

  const connected = signal(false);
  const connectionMessage = signal<string | null>(null);
  const testMessageResult = signal<string | null>(null);
  const autoConfigured = signal<AutoConfigureResult | null>(null);

  const editModels = injectProviderModels('chat', editTarget);
  const models = linkedSignal<ProviderModelsResponse | undefined, FetchedModels>({
    source: () => editModels.data(),
    computation: (answer, previous) => (answer ? fetchedFrom(answer) : (previous?.value ?? NOTHING_FETCHED)),
  });
  const modelsMessage = computed(() => models().message);

  const requirements = () => providerRequirements(providers(), form.value().provider);
  const keyId = () => outboundApiKeyId(form.value().provider, form.value().apiKeyId, providers(), apiKeys());
  const baseUrl = () => outboundBaseUrl(form.value().provider, form.value().baseUrl, providers());
  const target = (): ProviderModelsTarget => ({
    provider: form.value().provider,
    apiKeyId: keyId() || undefined,
    baseUrl: baseUrl() || undefined,
  });

  /** Run a chat probe and give back the line to show, or throw the sentence to show. */
  const runProbe = async (input: ProviderProbeInput, passed: string, failed: string): Promise<string> => {
    let result: { ok: boolean; message?: string; error?: string };
    try {
      result = await probe.mutateAsync(input);
    } catch (error) {
      throw new Error(apiErrorMessage(error, failed));
    }
    if (!result.ok) throw new Error(result.error || failed);
    return result.message || passed;
  };

  return {
    connectOp,
    fetchModelsOp,
    testMessageOp,
    autoConfigureOp,
    connected,
    connectionMessage,
    models,
    modelsMessage,
    testMessageResult,
    autoConfigured,

    connect: async () => {
      const message = await connectOp.execute(async () => {
        if (!form.value().provider) throw new Error('Provider is required');
        const needs = requirements();
        if (needs.requiresBaseUrl && !form.value().baseUrl) throw new Error('Base URL is required for this provider');
        // Judged on what may leave, not on what is held: a key the select
        // cannot show is not a key chosen for this provider (Bug 76).
        if (needs.requiresApiKey && !keyId()) throw new Error('API Key is required for this provider');
        return runProbe(target(), 'Connection successful!', 'Connection test failed');
      });
      connected.set(message !== null);
      connectionMessage.set(message);
    },

    fetchModels: async () => {
      const answer = await fetchModelsOp.execute(async () => {
        if (requirements().requiresBaseUrl && !form.value().baseUrl) {
          throw new Error('Base URL is required for this provider');
        }
        try {
          return await requestModels(target());
        } catch (error) {
          throw new Error(apiErrorMessage(error, 'Failed to fetch models'));
        }
      });
      if (answer) models.set(fetchedFrom(answer));
      else models.update((held) => ({ ...held, ids: [], message: null }));
    },

    testMessage: async () => {
      const message = await testMessageOp.execute(async () => {
        const draft = form.value();
        if (!draft.modelName) throw new Error('Model name is required');
        return runProbe(
          { ...target(), modelName: draft.modelName, parameters: outboundSamplingParameters(draft, requirements()) },
          'Test message sent successfully!',
          'Test message failed',
        );
      });
      testMessageResult.set(message);
    },

    autoConfigure: async () => {
      const figures = await autoConfigureOp.execute(async () => {
        const { provider, modelName } = form.value();
        if (!provider) throw new Error('Provider is required');
        if (!modelName) throw new Error('Model name is required');
        const answer = await fetchJson<{ suggestions: AutoConfigureResult }>('/api/v1/connection-profiles?action=auto-configure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // The route decides what the provider's own catalog says.
          body: JSON.stringify({ provider, modelName, baseUrl: baseUrl() || null, apiKeyId: keyId() || null }),
        });
        if (!answer.ok || !answer.data) throw new Error(answer.error || 'Auto-configure failed');
        return answer.data.suggestions;
      });
      if (figures) form.update((draft) => withAutoConfiguration(draft, figures));
      autoConfigured.set(figures);
    },
  };
}
