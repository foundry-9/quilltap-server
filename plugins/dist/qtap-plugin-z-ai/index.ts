/**
 * Z.AI Provider Plugin for Quilltap
 * Main entry point that exports the plugin configuration
 *
 * This plugin provides:
 * - Chat completion using Z.AI's GLM models (glm-4.6, glm-4.5 series, glm-4-32b-0414-128k)
 * - Vision capabilities (glm-4.5v, glm-4.6v family)
 * - Function calling / tool use
 * - Native web search via Z.AI's web_search tool
 * - Image generation using CogView-4 and GLM-Image
 */

import type { ImageProviderConstraints, ProviderOptionsSchema } from '@quilltap/plugin-sdk';
import { defineProvider } from '@quilltap/plugin-sdk/runtime';
import { ZAIProvider } from './provider';
import { ZAIImageProvider } from './image-provider';
import { STATIC_CHAT_MODEL_IDS, STATIC_MODELS } from './models';

/**
 * Image generation constraints for Z.AI's CogView / GLM-Image models.
 * Z.AI supports discrete recommended sizes rather than aspect ratios.
 * glm-image requires width/height in 1024-2048px, divisible by 32.
 * cogview-4 accepts 512-2048px, divisible by 16.
 */
const Z_AI_IMAGE_CONSTRAINTS: ImageProviderConstraints = {
  maxPromptBytes: 4000,
  promptConstraintWarning: 'Z.AI image prompts should stay under ~4000 characters for reliable results.',
  maxImagesPerRequest: 1,
  supportedSizes: [
    '1024x1024',
    '1280x1280',
    '1568x1056',
    '1056x1568',
    '1664x928',
    '928x1664',
    '1472x1104',
    '1104x1472',
  ],
  // Z.AI takes a concrete size (OpenAI-shaped HTTP). Portrait/landscape use the
  // 1056x1568 / 1568x1056 pair from the advertised set; square is 1024x1024.
  orientationSupport: {
    strategy: 'size',
    portrait: { size: '1056x1568', nominalWidth: 1056, nominalHeight: 1568 },
    landscape: { size: '1568x1056', nominalWidth: 1568, nominalHeight: 1056 },
    square: { size: '1024x1024', nominalWidth: 1024, nominalHeight: 1024 },
  },
};

const metadata = {
  providerName: 'Z_AI',
  displayName: 'Z.AI (GLM)',
  description: 'Z.AI GLM models with chat, vision, tool use, web search, and CogView image generation',
  abbreviation: 'ZAI',
} as const;

const config = {
  requiresApiKey: true,
  requiresBaseUrl: false,
  apiKeyLabel: 'Z.AI API Key',
} as const;

/** What the chat provider supports beyond plain chat. The parts the plugin exports (text and image) say what it offers. */
const capabilities = {
  webSearch: true,
  toolUse: true,
} as const;

const attachmentSupport = {
  supportsAttachments: true as const,
  supportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as string[],
  description: 'Images (JPEG, PNG, GIF, WebP) — requires a vision model (e.g. glm-4.5v, glm-4.6v)',
  notes: 'Z.AI vision models accept image URLs or base64; limit 5MB per image, max 6000×6000 pixels.',
  maxBase64Size: 5 * 1024 * 1024,
};

const messageFormat = {
  supportsNameField: true,
  supportedRoles: ['user', 'assistant'] as ('user' | 'assistant')[],
  maxNameLength: 64,
};

const cheapModels = {
  defaultModel: 'glm-4.5-flash',
  recommendedModels: ['glm-4.5-flash', 'glm-4.5-air'],
};

/**
 * Connection-profile options rendered by the host's profile editor.
 *
 * `thinking` is stored as a flat string in `parameters`; the provider
 * normalizes it to Z.AI's wire shape (`{ type: 'enabled' | 'disabled' }`)
 * at request time in `applyProfileParameters`. GLM models stream their
 * chain-of-thought as `reasoning_content` ONLY when thinking is enabled —
 * with no toggle the Salon's thinking block stays empty.
 *
 * `reasoning_effort` dials back GLM-5.2's thinking effort. It is stored as a
 * flat enum string and forwarded verbatim, but ONLY on glm-5.2-and-newer
 * (the provider gates it). Left blank, glm-5.2 still gets `high` applied in
 * the provider — deliberately, to undo the API's expensive `max` default.
 */
const optionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Z.AI Options',
      helpText:
        "Thinking mode enables the GLM reasoning models' extended chain-of-thought, shown in the Salon (display only; never re-fed to the model). Only the hybrid-reasoning GLM models (glm-4.5/4.6 family, glm-5.x) produce it; with thinking off, nothing appears.",
      fields: [
        {
          key: 'thinking',
          label: 'Thinking Mode',
          type: 'enum',
          default: '',
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'enabled', label: 'Enabled' },
            { value: 'disabled', label: 'Disabled' },
          ],
        },
        {
          key: 'reasoning_effort',
          label: 'Reasoning Effort',
          type: 'enum',
          default: '',
          helpText:
            "A dial for how hard glm-5.2 cogitates before it speaks (thinking must be lit; lesser models pay it no heed). Minimal all but silences the rumination; High and Max open the throttle — and mind that low and medium quietly fold up to High, xhigh up to Max. Leave it at (model default) and glm-5.2 still sets to High of its own accord, sparing you the API's spendthrift Max. glm-5.3-flash will not be talked out of thinking at all: Disabled thinking is quietly ignored for it, and Minimal is raised to Low.",
          enumValues: [
            { value: '', label: '(model default)' },
            { value: 'minimal', label: 'Minimal' },
            { value: 'high', label: 'High' },
            { value: 'max', label: 'Max' },
          ],
        },
      ],
    },
  ],
};

/**
 * Image-profile options: the default size, with Z.AI's recommended sizes, as
 * the host's hand-written image panel offered them, so that panel can be
 * retired. The host lifts `size` onto `ImageGenParams.size`.
 */
const imageOptionsSchema: ProviderOptionsSchema = {
  groups: [
    {
      title: 'Z.AI Image Options',
      fields: [
        {
          key: 'size',
          label: 'Default Size',
          type: 'enum',
          default: '1024x1024',
          helpText: "Z.AI's recommended sizes for CogView and GLM-Image",
          enumValues: [
            { value: '1024x1024', label: 'Square (1024x1024)' },
            { value: '1280x1280', label: 'Square (1280x1280)' },
            { value: '1568x1056', label: 'Landscape (1568x1056)' },
            { value: '1664x928', label: 'Wide (1664x928)' },
            { value: '1472x1104', label: 'Landscape (1472x1104)' },
            { value: '1056x1568', label: 'Portrait (1056x1568)' },
            { value: '928x1664', label: 'Tall (928x1664)' },
            { value: '1104x1472', label: 'Portrait (1104x1472)' },
          ],
        },
      ],
    },
  ],
};

export const plugin = defineProvider({
  pluginName: 'qtap-plugin-z-ai',
  metadata,
  config,

  icon: {
    viewBox: '0 0 24 24',
    paths: [
      // Stylized "Z" glyph
      { d: 'M5 4h14v3l-9 10h9v3H5v-3l9-10H5V4z', fill: 'currentColor' },
    ],
  },

  // The provider unions a live list with the static chat catalog itself, and
  // answers nothing when there is none; `staticModelIds` then stands in where
  // a list is only shown, never saved.
  provider: () => new ZAIProvider(),
  staticModelIds: STATIC_CHAT_MODEL_IDS,

  text: {
    capabilities,
    attachmentSupport,
    messageFormat,
    charsPerToken: 3.5,
    cheapModels,
    defaultContextWindow: 131072,

    /**
     * Connection-profile options schema rendered by the host's profile editor.
     */
    getProviderOptionsSchema: () => optionsSchema,

    /**
     * Static model info. Context windows below are per Z.AI's published
     * specifications where available; vision models have a reduced context
     * window relative to text-only siblings.
     */
    getModelInfo: () => STATIC_MODELS,

    /**
     * Which profile option decides whether a turn will be a thinking turn, so
     * the profile editor can warn that a reasoning model handles the
     * multi-character `[Name]` prefill badly (#483). `(model default)` — the
     * empty string — leaves the answer to the model's `thinksByDefault` flag.
     */
    thinkingTurnRule: {
      optionKey: 'thinking',
      enabledValues: ['enabled'],
      disabledValues: ['disabled'],
    },

    /**
     * Z.AI uses the OpenAI function-tool format. Its native web_search tool is
     * attached separately at send time when params.webSearchEnabled is true.
     */
    tools: { format: 'openai' },
  },

  image: {
    createProvider: () => new ZAIImageProvider(),
    getConstraints: (): ImageProviderConstraints => Z_AI_IMAGE_CONSTRAINTS,
    getOptionsSchema: (): ProviderOptionsSchema => imageOptionsSchema,
  },
});

export default plugin;
