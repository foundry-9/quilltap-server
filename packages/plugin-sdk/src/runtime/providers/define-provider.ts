/**
 * The provider plugin kit.
 *
 * A provider plugin says who it is (`metadata`, `config`, `icon`), how to make
 * its text provider (`provider`), which tool format that provider speaks
 * (`text.tools.format`, and `textMarkers` for tool calls a model writes out as
 * text), and whatever is really its own. {@link defineProvider} fills in the
 * contract's `ProviderPlugin` members every provider used to write by hand:
 *
 * - `validateApiKey(key, baseUrl)` asks `provider(baseUrl).validateApiKey(key)`
 *   and answers `false`, with a log line, when that throws;
 * - `text.createProvider` is `provider`;
 * - `text.getAvailableModels` asks the provider and adds `staticModelIds` it
 *   did not list; when the provider throws, it answers `staticModelIds`;
 * - the five `text.tools` hooks come from `format` and `textMarkers`.
 *
 * Any of them can be given instead. The tool hooks are derived here, in the
 * runtime, not by the host: the converters and parsers are runtime code, which
 * the host does not import.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/define-provider
 */

import type {
  AnthropicToolDefinition,
  EmbeddingProviderPart,
  GoogleToolDefinition,
  ImageProviderPart,
  OpenAIToolDefinition,
  PluginIconData,
  ProviderConfigRequirements,
  ProviderMetadata,
  ProviderPlugin,
  TextProvider,
  TextProviderPart,
  TextProviderToolHooks,
  ToolCallRequest,
  ToolFormatType,
  UniversalTool,
} from '@quilltap/plugin-sdk';
import { createPluginLogger } from '../logging/plugin-logger';
import { parseAnthropicToolCalls, parseGoogleToolCalls, parseOpenAIToolCalls } from '../tools/parsers';
import { convertToAnthropicFormat, convertToGoogleFormat } from '../tools/converters';
import {
  convertToToolCallRequest,
  hasAnyXMLToolMarkers,
  hasToolUseMarkers,
  parseAllXMLAsToolCalls,
  parseToolUseFormat,
  stripAllXMLToolMarkers,
  stripToolUseMarkers,
} from '../tools/text-parsers';

/**
 * Which text markup a model may write a tool call in, when it writes one out
 * instead of calling the tool natively.
 *
 * - `xml`: every XML form the runtime reads (`<function_calls>`,
 *   `<tool_call>`, `<function_call name=…>`, `<tool_use>`, `<invoke>`).
 * - `tool-use`: `<tool_use>` only (Gemini's habit).
 */
export type TextToolMarkers = 'xml' | 'tool-use';

/** The tool part of a provider spec: the format, and any hook given instead of the derived one. */
export interface ProviderToolsSpec extends Omit<TextProviderToolHooks, 'format'> {
  /** The wire format of the provider's tools; decides `formatTools` and `parseToolCalls`. */
  format: ToolFormatType;
  /** The text markup the three text-marker hooks read. Default `xml`. */
  textMarkers?: TextToolMarkers;
}

/** The text part of a provider spec: the contract's, less what the kit fills in. */
export type ProviderTextSpec = Omit<TextProviderPart, 'createProvider' | 'getAvailableModels' | 'tools'> & {
  /** Given instead of the derived model list. */
  getAvailableModels?: TextProviderPart['getAvailableModels'];
  tools: ProviderToolsSpec;
};

/** What a provider plugin supplies; {@link defineProvider} does the rest. */
export interface ProviderSpec<P extends TextProvider = TextProvider> {
  /** The plugin's name, for its log lines (`qtap-plugin-ollama`). */
  pluginName: string;
  metadata: ProviderMetadata;
  config: ProviderConfigRequirements;
  icon?: PluginIconData;
  /** Makes the text provider for a base URL; becomes `text.createProvider`. */
  provider: (baseUrl?: string) => P;
  /**
   * Model IDs added to the provider's own list, and answered alone when
   * listing fails.
   */
  staticModelIds?: readonly string[];
  /** Given instead of the derived key check. */
  validateApiKey?: ProviderPlugin['validateApiKey'];
  dispose?: ProviderPlugin['dispose'];
  text: ProviderTextSpec;
  image?: ImageProviderPart;
  embedding?: EmbeddingProviderPart;
}

type Logger = ReturnType<typeof createPluginLogger>;

function asError(error: unknown): Error | undefined {
  return error instanceof Error ? error : undefined;
}

/** The universal (OpenAI-shape) tools in a list, warning about any other entry. */
function openAITools(tools: unknown, log: () => Logger): OpenAIToolDefinition[] {
  const formatted: OpenAIToolDefinition[] = [];
  for (const tool of tools as (OpenAIToolDefinition | Record<string, unknown>)[]) {
    if (!('function' in tool)) {
      log().warn('Skipping tool with invalid format', { context: 'plugin.formatTools' });
      continue;
    }
    formatted.push(tool as OpenAIToolDefinition);
  }
  return formatted;
}

/** An OpenAI-shape tool as a universal one, with the defaults the Anthropic converter needs. */
function universalTool(tool: OpenAIToolDefinition): UniversalTool {
  return {
    type: 'function',
    function: {
      name: tool.function.name,
      description: tool.function.description ?? '',
      parameters: {
        type: 'object',
        properties: tool.function.parameters?.properties ?? {},
        required: tool.function.parameters?.required ?? [],
      },
    },
  };
}

/** `formatTools` for a wire format: an empty list, with an error logged, if conversion throws. */
function deriveFormatTools(format: ToolFormatType, log: () => Logger): NonNullable<TextProviderToolHooks['formatTools']> {
  const convert: (tool: OpenAIToolDefinition) => OpenAIToolDefinition | AnthropicToolDefinition | GoogleToolDefinition =
    format === 'anthropic'
      ? (tool) => convertToAnthropicFormat(universalTool(tool))
      : format === 'google'
        ? (tool) => convertToGoogleFormat(tool)
        : (tool) => tool;
  return (tools: unknown) => {
    try {
      return openAITools(tools, log).map(convert);
    } catch (error) {
      log().error(`Error formatting tools in the ${format} format`, { context: 'plugin.formatTools' }, asError(error));
      return [];
    }
  };
}

/** Gemini's provider hands back calls it already pulled out as `functionCalls`. */
function parseGoogleResponse(response: unknown): ToolCallRequest[] {
  const pre = (response as { functionCalls?: unknown } | null | undefined)?.functionCalls;
  if (Array.isArray(pre)) {
    return pre.map((fc: { name: string; args?: Record<string, unknown> }) => ({ name: fc.name, arguments: fc.args || {} }));
  }
  return parseGoogleToolCalls(response);
}

/** `parseToolCalls` for a wire format: an empty list, with an error logged, if parsing throws. */
function deriveParseToolCalls(format: ToolFormatType, log: () => Logger): NonNullable<TextProviderToolHooks['parseToolCalls']> {
  const parse =
    format === 'anthropic' ? parseAnthropicToolCalls : format === 'google' ? parseGoogleResponse : parseOpenAIToolCalls;
  return (response: unknown) => {
    try {
      return parse(response);
    } catch (error) {
      log().error(`Error parsing tool calls in the ${format} format`, { context: 'plugin.parseToolCalls' }, asError(error));
      return [];
    }
  };
}

/** The three text-marker hooks for a markup. */
function deriveTextMarkerHooks(
  markers: TextToolMarkers,
  log: () => Logger
): Required<Pick<TextProviderToolHooks, 'hasTextToolMarkers' | 'parseTextToolCalls' | 'stripTextToolMarkers'>> {
  const parse =
    markers === 'tool-use'
      ? (text: string) => parseToolUseFormat(text).map(convertToToolCallRequest)
      : (text: string) => parseAllXMLAsToolCalls(text);
  return {
    hasTextToolMarkers: markers === 'tool-use' ? hasToolUseMarkers : hasAnyXMLToolMarkers,
    parseTextToolCalls: (text: string) => {
      try {
        return parse(text);
      } catch (error) {
        log().error('Error parsing text tool calls', { context: 'plugin.parseTextToolCalls' }, asError(error));
        return [];
      }
    },
    stripTextToolMarkers:
      markers === 'tool-use'
        ? (text: string) =>
            stripToolUseMarkers(text)
              .replace(/\n{3,}/g, '\n\n')
              .replace(/  +/g, ' ')
              .trim()
        : stripAllXMLToolMarkers,
  };
}

/** Drop the keys whose value is undefined, so a hook not given does not hide the derived one. */
function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

/**
 * Build a complete contract-1 `ProviderPlugin` from a provider spec.
 *
 * @param spec - What is really this provider's; see {@link ProviderSpec}
 * @returns The plugin to export as `plugin`
 */
export function defineProvider<P extends TextProvider>(spec: ProviderSpec<P>): ProviderPlugin {
  const log = () => createPluginLogger(spec.pluginName);
  const { tools, getAvailableModels, ...textRest } = spec.text;
  const { format, textMarkers = 'xml', ...toolOverrides } = tools;
  const staticModelIds = [...(spec.staticModelIds ?? [])];

  const validateApiKey: ProviderPlugin['validateApiKey'] =
    spec.validateApiKey ??
    (async (apiKey: string, baseUrl?: string) => {
      try {
        const valid = await spec.provider(baseUrl).validateApiKey(apiKey);
        log().debug('API key checked', { context: 'plugin.validateApiKey', provider: spec.metadata.providerName, valid });
        return valid;
      } catch (error) {
        log().error(
          'API key check failed',
          { context: 'plugin.validateApiKey', provider: spec.metadata.providerName, baseUrl },
          asError(error)
        );
        return false;
      }
    });

  const listModels: TextProviderPart['getAvailableModels'] =
    getAvailableModels ??
    (async (apiKey: string, baseUrl?: string) => {
      try {
        const listed = await spec.provider(baseUrl).getAvailableModels(apiKey);
        const seen = new Set(listed);
        const models = [...listed, ...staticModelIds.filter((id) => !seen.has(id))];
        log().debug('Listed models', {
          context: 'plugin.getAvailableModels',
          provider: spec.metadata.providerName,
          listed: listed.length,
          count: models.length,
        });
        return models;
      } catch (error) {
        log().error(
          'Failed to fetch models; answering the static list',
          { context: 'plugin.getAvailableModels', provider: spec.metadata.providerName, baseUrl, fallback: staticModelIds.length },
          asError(error)
        );
        return [...staticModelIds];
      }
    });

  const plugin: ProviderPlugin = {
    metadata: spec.metadata,
    config: spec.config,
    validateApiKey,
    text: {
      ...textRest,
      createProvider: spec.provider,
      getAvailableModels: listModels,
      tools: {
        format,
        formatTools: deriveFormatTools(format, log),
        parseToolCalls: deriveParseToolCalls(format, log),
        ...deriveTextMarkerHooks(textMarkers, log),
        ...defined(toolOverrides),
      },
    },
  };
  if (spec.icon !== undefined) plugin.icon = spec.icon;
  if (spec.dispose !== undefined) plugin.dispose = spec.dispose;
  if (spec.image !== undefined) plugin.image = spec.image;
  if (spec.embedding !== undefined) plugin.embedding = spec.embedding;
  return plugin;
}
