/**
 * What an Ollama server has installed: the live model catalog, and the plain
 * lists of chat and embedding models.
 *
 * Both list models with /api/tags, then ask /api/show about each for its
 * capabilities and context length. Ollama publishes no maximum output length,
 * so maxOutputTokens is always left undefined; capability flags are set only
 * when the server reports a `capabilities` array (older servers omit it).
 */

import { callSignal, createPluginLogger, getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';
import type { ModelInfo } from '@quilltap/plugin-sdk';

const logger = createPluginLogger('qtap-plugin-ollama');

const SHOW_CONCURRENCY = 4;

interface OllamaTagsResponse {
  models?: Array<{ name?: string; model?: string }>;
}

interface OllamaShowResponse {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
}

function contextLengthOf(modelInfo: Record<string, unknown> | undefined): number | undefined {
  if (!modelInfo) return undefined;
  const arch = modelInfo['general.architecture'];
  if (typeof arch !== 'string' || !arch) return undefined;
  const value = modelInfo[`${arch}.context_length`];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** The names of the installed models. Throws when the server does not list them. */
async function installedModelNames(baseUrl: string): Promise<string[]> {
  const response = await fetch(`${baseUrl}/api/tags`, {
    method: 'GET',
    headers: { 'User-Agent': getQuilltapUserAgent() },
    signal: callSignal('modelList'),
  });
  if (!response.ok) {
    throw new Error(`Ollama /api/tags failed: ${response.status}`);
  }
  const tags = (await response.json()) as OllamaTagsResponse;
  return (tags.models ?? []).map((m) => m.name ?? m.model).filter((n): n is string => !!n);
}

/** Ask `ask` about every model, a few at a time; the answers keep the models' order. */
async function forEachModel<T>(names: readonly string[], ask: (name: string) => Promise<T>): Promise<T[]> {
  const results = new Array<T>(names.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const i = next++;
      results[i] = await ask(names[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(SHOW_CONCURRENCY, names.length) }, worker));
  return results;
}

/**
 * What the server says of one model. Throws when it does not answer. The
 * request has its own time limit unless the caller passes one.
 */
async function askAbout(
  baseUrl: string,
  name: string,
  signal: AbortSignal = callSignal('modelList')
): Promise<{ capabilities?: string[]; modelInfo?: Record<string, unknown> }> {
  const response = await fetch(`${baseUrl}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': getQuilltapUserAgent() },
    body: JSON.stringify({ model: name }),
    signal,
  });
  if (!response.ok) {
    throw new Error(`Ollama /api/show failed for ${name}: ${response.status}`);
  }
  const data = (await response.json()) as OllamaShowResponse;
  return {
    capabilities: Array.isArray(data.capabilities) ? data.capabilities : undefined,
    modelInfo: data.model_info,
  };
}

/**
 * Whether a model can chat: any but one that only embeds. A model whose
 * capabilities are unknown (a server too old to report them) may do either.
 */
function canChat(capabilities: string[] | undefined): boolean {
  return !capabilities || capabilities.includes('completion') || !capabilities.includes('embedding');
}

/** Whether a model can embed, as far as the server says. */
function canEmbed(capabilities: string[] | undefined): boolean {
  return !capabilities || capabilities.includes('embedding');
}

/**
 * The names of the installed models that can do one kind of work. Throws when
 * the server does not list its models; a model it lists and will not describe
 * stays in, since nothing says it cannot do the work.
 *
 * All the descriptions share one time limit, so a server that lists its models
 * and then stalls costs one wait, not one for every few models (#1088). The
 * models not described by then stay in too.
 */
export async function listInstalledModels(baseUrl: string, kind: 'chat' | 'embedding'): Promise<string[]> {
  const names = await installedModelNames(baseUrl);
  const suits = kind === 'chat' ? canChat : canEmbed;
  const deadline = callSignal('modelList');
  let undescribed = 0;
  const kept = await forEachModel(names, async (name) => {
    if (!deadline.aborted) {
      try {
        return suits((await askAbout(baseUrl, name, deadline)).capabilities);
      } catch (error) {
        // Past the limit, one warning below speaks for every model left.
        if (!deadline.aborted) {
          logger.warn('Ollama did not describe a model; keeping it in the list', {
            context: 'listInstalledModels',
            baseUrl,
            model: name,
            kind,
            error: error instanceof Error ? error.message : String(error),
          });
          return true;
        }
      }
    }
    undescribed++;
    return true;
  });
  if (undescribed > 0) {
    logger.warn('Ollama did not describe every model in time; keeping the rest in the list', {
      context: 'listInstalledModels',
      baseUrl,
      kind,
      installed: names.length,
      undescribed,
    });
  }
  const models = names.filter((_, i) => kept[i]);
  logger.debug('Listed installed Ollama models', {
    context: 'listInstalledModels',
    baseUrl,
    kind,
    installed: names.length,
    count: models.length,
  });
  return models;
}

async function showModel(baseUrl: string, name: string): Promise<ModelInfo | null> {
  const { capabilities: caps, modelInfo } = await askAbout(baseUrl, name);

  if (!canChat(caps)) {
    logger.debug('Skipping embedding-only model', { context: 'getModelCatalog', model: name });
    return null;
  }

  const info: ModelInfo = { id: name, name, contextWindow: contextLengthOf(modelInfo) };
  if (caps) {
    info.supportsTools = caps.includes('tools');
    info.supportsImages = caps.includes('vision');
    info.supportsThinking = caps.includes('thinking');
  }
  return info;
}

/**
 * Fetch the detailed model list from an Ollama server. Throws if the server
 * is unreachable or any lookup fails, rather than returning a partial list.
 */
export async function fetchOllamaModelCatalog(baseUrl: string): Promise<ModelInfo[]> {
  let names: string[];
  try {
    names = await installedModelNames(baseUrl);
  } catch (error) {
    logger.error('Ollama model catalog listing failed', { context: 'getModelCatalog', baseUrl }, error instanceof Error ? error : undefined);
    throw error;
  }
  const results = await forEachModel(names, (name) => showModel(baseUrl, name));

  const catalog = results.filter((m): m is ModelInfo => m !== null);
  logger.debug('Fetched Ollama model catalog', { context: 'getModelCatalog', baseUrl, listed: names.length, count: catalog.length });
  return catalog;
}
