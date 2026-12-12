/**
 * Model management for a llama-server running as a router.
 *
 * A router (`llama-server` started with no `-m`) keeps a cache of models and
 * can be told over HTTP to download one from Hugging Face, load it, unload it
 * or delete it. A single-model server can do none of this, and says so by
 * leaving `role` off its `/props`.
 *
 * Every call and response shape here was exercised against build b12774:
 *
 *   GET    /models                 the cache, each entry with a status
 *   POST   /models        {model}  download `<user>/<model>[:quant]`
 *   POST   /models/load   {model}  load into memory
 *   POST   /models/unload {model}  unload — or, on a download, pause it
 *   DELETE /models?model=…         delete from the cache
 *   GET    /models/sse             events, including `download_progress`
 *
 * The object exported as `modelManagement` implements `ProviderModelManager`
 * from `@quilltap/plugin-sdk`, and is set on the plugin's text part in `index.ts`.
 */

import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import type { ManagedModel, ManagedModelStatus, ProviderModelManager } from '@quilltap/plugin-sdk';
import { buildHeaders, fetchProps, llamaCppRequest, normalizeBaseUrl } from './server-info';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/**
 * How long a management call (not a download — that runs on the server) may
 * take. The SDK's call-budget table has no kind for asking a server to load,
 * unload, fetch or delete a model, so this plugin keeps its own.
 */
const MANAGEMENT_TIMEOUT_MS = 30_000;

/** How long to listen to the event stream for progress on running downloads. */
const PROGRESS_SAMPLE_MS = 1_200;

interface RouterModelEntry {
  id?: string;
  status?: { value?: string };
  can_remove?: boolean;
  context_length?: number;
  architecture?: { input_modalities?: string[] };
  meta?: { size?: number } | null;
}

interface RouterProps {
  role?: string;
  max_instances?: number;
  models_autoload?: boolean;
}

const KNOWN_STATUSES: readonly ManagedModelStatus[] = ['downloading', 'incomplete', 'unloaded', 'loading', 'loaded', 'sleeping'];

/** `<user>/<model>` with an optional `:quant`, which is what the server accepts. */
const HF_MODEL_NAME = /^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/;

const SINGLE_MODEL_REASON =
  'This llama-server was started with one model, so it has nothing to manage. ' +
  'Start llama-server with no -m (router mode) to download, load and unload models from here.';

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Turn one `/models` entry into the shape the host shows. */
export function toManagedModel(entry: RouterModelEntry): ManagedModel | null {
  if (!entry.id) return null;
  const raw = entry.status?.value;
  const status = (KNOWN_STATUSES as readonly string[]).includes(raw ?? '') ? (raw as ManagedModelStatus) : 'unknown';
  const inputs = entry.architecture?.input_modalities;
  const model: ManagedModel = {
    id: entry.id,
    status,
    canRemove: entry.can_remove === true,
  };
  const contextLength = positive(entry.context_length);
  if (contextLength) model.contextLength = contextLength;
  const sizeBytes = positive(entry.meta?.size);
  if (sizeBytes) model.sizeBytes = sizeBytes;
  if (Array.isArray(inputs)) model.supportsImages = inputs.includes('image');
  return model;
}

/**
 * Add up one `download_progress` event. A model can arrive as several files
 * (the weights and a vision projector), each reported under its own URL.
 */
export function sumDownloadProgress(progress: unknown): { doneBytes: number; totalBytes: number } | null {
  if (!progress || typeof progress !== 'object') return null;
  let doneBytes = 0;
  let totalBytes = 0;
  for (const file of Object.values(progress as Record<string, unknown>)) {
    if (!file || typeof file !== 'object') continue;
    const { done, total } = file as { done?: unknown; total?: unknown };
    if (typeof done === 'number' && done > 0) doneBytes += done;
    if (typeof total === 'number' && total > 0) totalBytes += total;
  }
  return totalBytes > 0 ? { doneBytes, totalBytes } : null;
}

/**
 * Listen to `/models/sse` just long enough to hear how far each running
 * download has got.
 *
 * `/models` says only that a model is downloading; the byte counts travel on
 * the event stream alone. The server reports progress several times a second,
 * so a short listen catches every active download, and stopping early once
 * each one has spoken keeps the common case quick. Never throws: progress is
 * a nicety, and the list is worth showing without it.
 */
export async function sampleDownloadProgress(
  baseUrl: string,
  apiKey: string,
  modelIds: readonly string[],
  sampleMs: number = PROGRESS_SAMPLE_MS
): Promise<Map<string, { doneBytes: number; totalBytes: number }>> {
  const heard = new Map<string, { doneBytes: number; totalBytes: number }>();
  if (modelIds.length === 0) return heard;
  const wanted = new Set(modelIds);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), sampleMs);
  try {
    const response = await fetch(`${baseUrl}/models/sse`, {
      headers: buildHeaders(apiKey),
      signal: controller.signal,
    });
    const reader = response.ok ? response.body?.getReader() : undefined;
    if (!reader) return heard;

    const decoder = new TextDecoder();
    let buffer = '';
    while (heard.size < wanted.size) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        let event: { model?: string; event?: string; data?: { progress?: unknown } };
        try {
          event = JSON.parse(line.slice(5).trim());
        } catch {
          continue;
        }
        if (event.event !== 'download_progress' || !event.model || !wanted.has(event.model)) continue;
        const progress = sumDownloadProgress(event.data?.progress);
        if (progress) heard.set(event.model, progress);
      }
    }
  } catch {
    // The timer's abort lands here, as does a server that drops the stream.
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return heard;
}

async function send(
  method: 'GET' | 'POST' | 'DELETE',
  baseUrl: string,
  path: string,
  apiKey: string,
  body?: Record<string, unknown>
): Promise<unknown> {
  logger.debug('llama.cpp management call', { context: 'modelManagement.send', baseUrl, method, path });
  const response = await llamaCppRequest(baseUrl, path, {
    method,
    apiKey,
    body,
    signal: AbortSignal.timeout(MANAGEMENT_TIMEOUT_MS),
  });
  return response.json().catch(() => null);
}

/** Refuse a management call on a server that is not a router, in plain words. */
async function requireRouter(baseUrl: string, apiKey: string): Promise<RouterProps> {
  const props = (await fetchProps(baseUrl, apiKey)) as RouterProps;
  if (props.role !== 'router') {
    throw new Error(SINGLE_MODEL_REASON);
  }
  return props;
}

function requireModelName(model: string): string {
  const name = typeof model === 'string' ? model.trim() : '';
  if (!name) throw new Error('A model name is required.');
  return name;
}

export const modelManagement: ProviderModelManager = {
  /**
   * What the server holds and what each model is doing. A single-model server
   * answers `manageable: false` with the reason, rather than an error — the
   * address is right, there is simply nothing here to manage.
   */
  async describe(apiKey, baseUrl) {
    const url = normalizeBaseUrl(baseUrl);
    const props = (await fetchProps(url, apiKey)) as RouterProps;
    if (props.role !== 'router') {
      logger.debug('llama.cpp server is not a router; nothing to manage', { context: 'modelManagement.describe', baseUrl: url });
      return { manageable: false, reason: SINGLE_MODEL_REASON, models: [] };
    }

    const listing = (await send('GET', url, '/models', apiKey)) as { data?: RouterModelEntry[] } | null;
    const models = (Array.isArray(listing?.data) ? listing.data : [])
      .map(toManagedModel)
      .filter((m): m is ManagedModel => m !== null);

    const downloading = models.filter((m) => m.status === 'downloading');
    const progress = await sampleDownloadProgress(url, apiKey, downloading.map((m) => m.id));
    for (const model of downloading) {
      const heard = progress.get(model.id);
      if (heard) model.download = heard;
    }

    logger.debug('Read llama.cpp router models', {
      context: 'modelManagement.describe',
      baseUrl: url,
      count: models.length,
      downloading: downloading.length,
      maxLoaded: props.max_instances,
    });
    return {
      manageable: true,
      maxLoaded: typeof props.max_instances === 'number' ? props.max_instances : undefined,
      autoload: typeof props.models_autoload === 'boolean' ? props.models_autoload : undefined,
      models,
    };
  },

  async load(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger.info('Loading llama.cpp model', { context: 'modelManagement.load', baseUrl: url, model: name });
    await send('POST', url, '/models/load', apiKey, { model: name });
  },

  /** Unload a model from memory. On a model that is downloading, this pauses the download. */
  async unload(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger.info('Unloading llama.cpp model', { context: 'modelManagement.unload', baseUrl: url, model: name });
    await send('POST', url, '/models/unload', apiKey, { model: name });
  },

  /**
   * Ask the server to fetch a model from Hugging Face. Returns once the server
   * has accepted the request; the download itself runs on the server, and its
   * progress shows up in `describe`. Asking again for a paused download
   * resumes it.
   */
  async download(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    if (!HF_MODEL_NAME.test(name)) {
      throw new Error(
        `"${name}" is not a Hugging Face model name. Use the form user/model, or user/model:quant to pick a size — for example ggml-org/gemma-3-4b-it-GGUF:Q4_K_M.`
      );
    }
    await requireRouter(url, apiKey);
    logger.info('Asking llama.cpp to download a model', { context: 'modelManagement.download', baseUrl: url, model: name });
    await send('POST', url, '/models', apiKey, { model: name });
  },

  async remove(apiKey, baseUrl, model) {
    const url = normalizeBaseUrl(baseUrl);
    const name = requireModelName(model);
    await requireRouter(url, apiKey);
    logger.info('Deleting llama.cpp model', { context: 'modelManagement.remove', baseUrl: url, model: name });
    await send('DELETE', url, `/models?model=${encodeURIComponent(name)}`, apiKey);
  },
};
