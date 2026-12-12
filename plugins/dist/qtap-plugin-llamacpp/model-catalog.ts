/**
 * Live model catalog for the llama.cpp provider.
 *
 * A llama-server is one of two things, and `/props` says which:
 *
 * - **A single-model server** (`llama-server -m model.gguf`). `/props` describes
 *   the loaded model exactly: the context size the server was *started* with
 *   (not the model's training maximum), whether its chat template handles
 *   tools, and whether a vision projector is loaded.
 * - **A router** (`llama-server` with no model, `role: "router"`). It lists
 *   every model it can serve and loads them on demand. Its `/props` describes
 *   no model, and asking about one by name would load it, so the catalog
 *   reports only what `/v1/models` already says about each.
 *
 * Fields the server does not state are left undefined — the host treats an
 * absent field as unknown and a present one as authoritative.
 */

import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import type { ModelInfo } from '@quilltap/plugin-sdk';
import {
  fetchModelEntries,
  fetchProps,
  type LlamaCppModelEntry,
  type LlamaCppProps,
} from './server-info';

const logger = createPluginLogger('qtap-plugin-llamacpp');

/**
 * Whether a chat template opens a reasoning block.
 *
 * `chat_template_caps` has no flag for this (it reports only whether the
 * template takes an *effort level*), so the template text is the evidence:
 * every thinking template names its switch or its tag.
 */
export function templateSupportsThinking(template: string | undefined): boolean | undefined {
  if (!template) return undefined;
  return /enable_thinking|reasoning_content|<think>|<\|channel\|>/.test(template) ? true : undefined;
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function acceptsImages(entry: LlamaCppModelEntry): boolean | undefined {
  const inputs = entry.architecture?.input_modalities;
  return Array.isArray(inputs) ? inputs.includes('image') : undefined;
}

/** Describe the one model a single-model server has loaded. */
export function describeLoadedModel(props: LlamaCppProps, entry: LlamaCppModelEntry | undefined): ModelInfo {
  const id = entry?.id || props.model_alias || 'default';
  const caps = props.chat_template_caps;
  const info: ModelInfo = {
    id,
    name: id,
    // The per-slot context the server allocated at launch. `meta.n_ctx_train`
    // is the model's ceiling, which the server will not honour unless it was
    // started that large — budgeting against it is how prompts get refused.
    contextWindow: positive(props.default_generation_settings?.n_ctx) ?? positive(entry?.meta?.n_ctx),
  };
  if (caps) {
    info.supportsTools = caps.supports_tools === true || caps.supports_tool_calls === true;
  }
  if (props.modalities) {
    info.supportsImages = props.modalities.vision === true;
  }
  // `thinksByDefault` is deliberately never set: a thinking template would
  // reason unprompted, but this plugin switches thinking off on every request
  // whose profile has not ticked Enable Thinking.
  if (templateSupportsThinking(props.chat_template)) {
    info.supportsThinking = true;
  }
  return info;
}

/** Describe one model a router lists, from the listing alone. */
export function describeRouterModel(entry: LlamaCppModelEntry): ModelInfo | null {
  if (!entry.id) return null;
  const info: ModelInfo = {
    id: entry.id,
    name: entry.id,
    // Present only once the router has the model loaded.
    contextWindow: positive(entry.meta?.n_ctx),
  };
  const images = acceptsImages(entry);
  if (images !== undefined) info.supportsImages = images;
  return info;
}

/**
 * Fetch the detailed model list from a llama-server. Throws if the server is
 * unreachable or refuses the key, rather than returning a partial list.
 */
export async function fetchLlamaCppModelCatalog(baseUrl: string, apiKey?: string): Promise<ModelInfo[]> {
  const [props, entries] = await Promise.all([
    fetchProps(baseUrl, apiKey),
    fetchModelEntries(baseUrl, apiKey),
  ]);

  const isRouter = props.role === 'router';
  const catalog = isRouter
    ? entries.map(describeRouterModel).filter((m): m is ModelInfo => m !== null)
    : [describeLoadedModel(props, entries[0])];

  logger.debug('Fetched llama.cpp model catalog', {
    context: 'getModelCatalog',
    baseUrl,
    role: isRouter ? 'router' : 'single',
    build: props.build_info,
    count: catalog.length,
    contextWindow: catalog[0]?.contextWindow,
  });
  return catalog;
}
