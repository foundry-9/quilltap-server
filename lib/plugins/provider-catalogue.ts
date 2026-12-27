/**
 * The provider catalogue — the one door for provider facts.
 *
 * Every fact the host knows about a provider (which kinds of profile it
 * serves, whether it needs a key or a base URL, whether it runs locally, what
 * attachments its plugin can send, its image and embedding models, its badge)
 * is read here, from the plugin registries, at call time. Nothing is cached:
 * the registries are refilled when a plugin is enabled, disabled, installed or
 * upgraded (`lib/plugins/loader.ts`), and the next call reads the new state.
 * Before plugins have loaded the registries are empty and the catalogue knows
 * no provider (the API routes are behind the readiness gate by then).
 *
 * Legacy names resolve at lookup through each plugin's `metadata.legacyNames`
 * (`resolveProviderName`); stored rows are never rewritten, so a profile saved
 * as `GOOGLE_IMAGEN` keeps that name and finds the Google plugin. The provider
 * registry's own `getProvider` stays exact, so every other reader of such a
 * row sees what it always saw.
 *
 * `GET /api/v1/providers` answers {@link listProviderFacts}; client code reads
 * that payload through `useProvidersQuery` with a `select`. Design:
 * docs/developer/features/complete/refactor-4-17-profile-kernel.md §5.5.
 *
 * @module plugins/provider-catalogue
 */

import type {
  AttachmentSupport,
  EmbeddingModelInfo,
  ImageGenerationModelInfo,
  ImageProviderConstraints,
  PluginIconData,
  ProviderConfigRequirements,
  ProviderOptionsSchema,
  ProviderPlugin,
  SearchProviderConfigRequirements,
  SearchProviderPlugin,
  ThinkingTurnRule,
} from '@quilltap/plugin-sdk';

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { ProviderKind } from '@/lib/schemas/provider-kind';
import { providerManagesModels } from '@/lib/llm/model-management';
import {
  deriveProviderCapabilities,
  getAttachmentSupport,
  providerRegistry,
  type ProviderCapabilities,
} from './provider-registry';
import { searchProviderRegistry } from './search-provider-registry';
import { providerRunsLocally } from './provider-locality';
import { attachmentMimeTypes } from '@/lib/llm/attachment-support';

// ============================================================================
// TYPES
// ============================================================================

/** A kind of work a provider can be asked for (named once, in `lib/schemas/provider-kind.ts`). */
export type { ProviderKind };

/**
 * What the catalogue knows about one provider. The first block is what
 * `GET /api/v1/providers` answered before the catalogue existed, unchanged
 * (an LLM entry carries `capabilities`, `optionsSchema`, `thinkingTurnRule`
 * and `managesModels`; a search entry none of them); the rest are the
 * catalogue's additions.
 */
export interface ProviderFacts {
  id: string;
  name: string;
  displayName: string;
  description: string;
  abbreviation: string;
  icon: PluginIconData | null;
  /** `llm` for a provider plugin (text, image or embedding parts), `search` for a web-search plugin. */
  type: 'llm' | 'search';
  capabilities?: ProviderCapabilities;
  configRequirements:
    | ProviderConfigRequirements
    | Pick<SearchProviderConfigRequirements, 'requiresApiKey' | 'requiresBaseUrl' | 'apiKeyLabel'>;
  optionsSchema?: ProviderOptionsSchema | null;
  thinkingTurnRule?: ThinkingTurnRule | null;
  managesModels?: boolean;

  /** The kinds of work the provider serves (its plugin's parts; `search` for a search plugin). */
  kinds: ProviderKind[];
  /** Whether the provider runs models on the user's own hardware. */
  runsLocally: boolean;
  /** Older names stored rows may still carry for this provider. */
  legacyNames: string[];
  /** What attachments the plugin can send with a chat request, or null without a text part. */
  attachmentSupport: AttachmentSupport | null;
  /** The plugin's declared image models (`[]` without an image part). */
  imageModels: ImageGenerationModelInfo[];
  /** The plugin's declared embedding models (`[]` without an embedding part). */
  embeddingModels: EmbeddingModelInfo[];
}

export interface ListProviderFactsOptions {
  /** Only the providers that serve this kind. */
  capability?: ProviderKind;
}

// ============================================================================
// SMALL FACTS (cheap; safe on hot paths)
// ============================================================================

/**
 * The name a provider is registered under, a legacy name resolved
 * (`GOOGLE_IMAGEN` → `GOOGLE`); a name no plugin knows comes back unchanged.
 * Stored rows keep the name they were saved with.
 */
export function resolveProviderName(name: string): string {
  return providerRegistry.resolveProviderName(name);
}

/**
 * Whether two provider names mean one plugin: the same name, or a legacy name
 * and the name it resolves to (`GOOGLE_IMAGEN` and `GOOGLE`). Case is ignored.
 * This is the one comparison behind "was this key saved for this provider".
 */
export function isSameProvider(a: string, b: string): boolean {
  if (a === b) return true;
  return resolveProviderName(a).toUpperCase() === resolveProviderName(b).toUpperCase();
}

/** The provider plugin a current or legacy name means, or null. */
function findProviderPlugin(name: string): ProviderPlugin | null {
  return providerRegistry.getProvider(resolveProviderName(name));
}

/** The kinds a provider plugin serves, from the parts it has. */
function kindsOf(plugin: ProviderPlugin): ProviderKind[] {
  const kinds: ProviderKind[] = [];
  if (plugin.text) kinds.push('chat');
  if (plugin.image) kinds.push('image');
  if (plugin.embedding) kinds.push('embedding');
  return kinds;
}

/**
 * Whether a provider (current or legacy name) serves this kind. A name no
 * installed plugin knows serves nothing.
 */
export function providerServes(name: string, capability: ProviderKind): boolean {
  if (capability === 'search') return searchProviderRegistry.hasProvider(name);
  const plugin = findProviderPlugin(name);
  const serves = !!plugin && kindsOf(plugin).includes(capability);
  logger.debug('[ProviderCatalogue] providerServes', { provider: name, capability, serves });
  return serves;
}

/**
 * The registered names of the providers that serve this kind, in registry
 * order (no legacy names).
 */
export function listProviderNames(capability: ProviderKind): string[] {
  if (capability === 'search') return searchProviderRegistry.getProviderNames();
  return providerRegistry
    .getAllProviders()
    .filter((plugin) => kindsOf(plugin).includes(capability))
    .map((plugin) => plugin.metadata.providerName);
}

/**
 * The provider's declared embedding models (`[]` when it serves no
 * embeddings), or null when no installed plugin answers to the name.
 */
export function providerEmbeddingModels(name: string): EmbeddingModelInfo[] | null {
  const plugin = findProviderPlugin(name);
  return plugin ? embeddingModelsOf(plugin) : null;
}

/**
 * The provider plugin's key and base-URL requirements (its `config`), by its
 * current or a legacy name, or null when no installed provider plugin
 * answers to it. The narrow reader behind "does this profile need a key"
 * (`lib/profiles/resolve-api-key.ts`), cheaper than the full facts.
 */
export function providerConfigRequirements(name: string): ProviderConfigRequirements | null {
  const config = findProviderPlugin(name)?.config ?? null;
  logger.debug('[ProviderCatalogue] providerConfigRequirements', { provider: name, known: !!config });
  return config;
}

/**
 * The image provider's declared constraints (`image.getConstraints()`: prompt
 * limit, sizes, aspect ratios, orientation and LoRA support), by its current
 * or a legacy name, or null when no installed plugin with an image part
 * answers to it or the plugin declares none. A plugin that throws costs a
 * warning line and answers null.
 */
export function providerImageConstraints(name: string): ImageProviderConstraints | null {
  const plugin = findProviderPlugin(name);
  if (!plugin?.image?.getConstraints) return null;
  try {
    return plugin.image.getConstraints() ?? null;
  } catch (error) {
    logger.warn('[ProviderCatalogue] Image constraints unavailable', {
      provider: name,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Whether the provider runs models on the user's own hardware (the answer
 * `isLocalProvider` gives): the plugin manifest's `runsLocally`, read from
 * every installed plugin's manifest at the plugin scan, whether the plugin is
 * switched on or not (`lib/plugins/provider-locality.ts`).
 */
export { providerRunsLocally };

/**
 * What attachments the provider's plugin can send with a chat request, or
 * null when no installed plugin with a text part answers to the name. Read
 * by registered name: legacy names belong to image providers only.
 */
export function providerAttachmentSupport(name: string): AttachmentSupport | null {
  return getAttachmentSupport(name);
}

/**
 * The MIME types the provider's plugin can send with a chat request: its
 * declared `supportedMimeTypes` when it supports attachments at all, else
 * `[]` (as for a provider no plugin knows).
 */
export function providerAttachmentMimeTypes(name: string): string[] {
  return attachmentMimeTypes(providerAttachmentSupport(name));
}

/**
 * The display names of the chat providers whose plugins can put image bytes
 * on the wire, in registry order.
 */
export function imageTransportingProviderNames(): string[] {
  return providerRegistry
    .getAllProviders()
    .filter((plugin) => {
      const support = plugin.text?.attachmentSupport;
      return support?.supportsAttachments === true
        && (support.supportedMimeTypes ?? []).some((type) => type.startsWith('image/'));
    })
    .map((plugin) => plugin.metadata.displayName || plugin.metadata.providerName);
}

// ============================================================================
// FULL FACTS
// ============================================================================

/**
 * Whether a declared image model is one to offer. An entry that declares LoRA
 * support for a model the image provider's own list leaves out is there for
 * profiles saved with it (`resolveLoraSupport` reads it): the provider has
 * stopped listing the model.
 */
function offersImageModel(plugin: ProviderPlugin, model: ImageGenerationModelInfo): boolean {
  if (!model.loraSupport) return true;
  try {
    const supported = plugin.image?.createProvider().supportedModels;
    return !Array.isArray(supported) || supported.includes(model.id);
  } catch {
    return true; // no model list without a base URL
  }
}

/** The plugin's image models to offer, or the image provider's own model list when it declares none. */
function imageModelsOf(plugin: ProviderPlugin): ImageGenerationModelInfo[] {
  if (!plugin.image) return [];
  if (typeof plugin.image.getModels === 'function') {
    try {
      return plugin.image.getModels().filter((model) => offersImageModel(plugin, model));
    } catch (error) {
      logger.warn('[ProviderCatalogue] Image getModels threw', {
        provider: plugin.metadata.providerName,
        error: getErrorMessage(error),
      });
      return [];
    }
  }
  try {
    const supported = plugin.image.createProvider().supportedModels;
    return Array.isArray(supported) ? supported.map((id) => ({ id, name: id })) : [];
  } catch (error) {
    logger.debug('[ProviderCatalogue] Image provider has no model list without a base URL', {
      provider: plugin.metadata.providerName,
      error: getErrorMessage(error),
    });
    return [];
  }
}

/** The plugin's declared embedding models. */
function embeddingModelsOf(plugin: ProviderPlugin): EmbeddingModelInfo[] {
  if (!plugin.embedding?.getModels) return [];
  try {
    return plugin.embedding.getModels();
  } catch (error) {
    logger.warn('[ProviderCatalogue] Embedding getModels threw', {
      provider: plugin.metadata.providerName,
      error: getErrorMessage(error),
    });
    return [];
  }
}

/** The plugin's connection-profile options schema, or null when it has none or the hook throws. */
function optionsSchemaOf(plugin: ProviderPlugin): ProviderOptionsSchema | null {
  try {
    return plugin.text?.getProviderOptionsSchema?.() ?? null;
  } catch (error) {
    logger.warn('[ProviderCatalogue] getProviderOptionsSchema threw', {
      provider: plugin.metadata.providerName,
      error: getErrorMessage(error),
    });
    return null;
  }
}

function providerPluginFacts(plugin: ProviderPlugin): ProviderFacts {
  const name = plugin.metadata.providerName;
  return {
    id: name,
    name,
    displayName: plugin.metadata.displayName,
    description: plugin.metadata.description,
    abbreviation: plugin.metadata.abbreviation,
    icon: plugin.icon || null,
    type: 'llm',
    capabilities: deriveProviderCapabilities(plugin),
    configRequirements: plugin.config,
    optionsSchema: optionsSchemaOf(plugin),
    // How the profile editor tells whether the profile in front of the user
    // will run a thinking turn (bug 85); declarative so it crosses the wire.
    thinkingTurnRule: plugin.text?.thinkingTurnRule ?? null,
    // Whether the provider's own server can download, load, unload and
    // delete models (`lib/llm/model-management.ts`).
    managesModels: providerManagesModels(name),
    kinds: kindsOf(plugin),
    runsLocally: providerRunsLocally(name),
    legacyNames: [...(plugin.metadata.legacyNames ?? [])],
    attachmentSupport: plugin.text?.attachmentSupport ?? null,
    imageModels: imageModelsOf(plugin),
    embeddingModels: embeddingModelsOf(plugin),
  };
}

function searchPluginFacts(plugin: SearchProviderPlugin): ProviderFacts {
  const name = plugin.metadata.providerName;
  return {
    id: name,
    name,
    displayName: plugin.metadata.displayName,
    description: plugin.metadata.description,
    abbreviation: plugin.metadata.abbreviation,
    icon: (plugin.icon as PluginIconData | undefined) || null,
    type: 'search',
    configRequirements: {
      requiresApiKey: plugin.config.requiresApiKey,
      requiresBaseUrl: plugin.config.requiresBaseUrl,
      apiKeyLabel: plugin.config.apiKeyLabel,
    },
    kinds: ['search'],
    runsLocally: false,
    legacyNames: [],
    attachmentSupport: null,
    imageModels: [],
    embeddingModels: [],
  };
}

/**
 * Everything the catalogue knows about one provider, by its current or a
 * legacy name, or null when no installed plugin answers to it.
 */
export function getProviderFacts(name: string): ProviderFacts | null {
  const plugin = findProviderPlugin(name);
  if (plugin) return providerPluginFacts(plugin);
  const search = searchProviderRegistry.getProvider(name);
  if (search) return searchPluginFacts(search);
  logger.debug('[ProviderCatalogue] No installed plugin answers to this provider name', { provider: name });
  return null;
}

/**
 * Every installed provider's facts: provider plugins first, then search
 * plugins, each in registry order; only those serving `capability` when given.
 */
export function listProviderFacts(options: ListProviderFactsOptions = {}): ProviderFacts[] {
  const all = [
    ...providerRegistry.getAllProviders().map(providerPluginFacts),
    ...searchProviderRegistry.getAllProviders().map(searchPluginFacts),
  ];
  const { capability } = options;
  const listed = capability ? all.filter((facts) => facts.kinds.includes(capability)) : all;
  logger.debug('[ProviderCatalogue] Listed provider facts', {
    capability: capability ?? null,
    count: listed.length,
    total: all.length,
  });
  return listed;
}
