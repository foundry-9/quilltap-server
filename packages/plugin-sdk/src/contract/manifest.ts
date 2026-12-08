/**
 * The plugin manifest (contract 1): the one definition of `manifest.json`.
 *
 * The host validates every contract-1 manifest against this schema when it
 * scans and when it installs, the published JSON schema
 * (`public/schemas/plugin-manifest.schema.json`) is generated from it, and the
 * `PluginManifest` type is inferred from it, so a manifest that type-checks is
 * a manifest the host accepts.
 *
 * Every top-level field the host acts on is here, and nothing else: a
 * top-level key the schema does not name is an error.
 *
 * @module @quilltap/plugin-sdk/contract/manifest
 */

import { z } from 'zod';

// ============================================================================
// ENUMS
// ============================================================================

/**
 * What a plugin provides. Each capability names the module export the host
 * reads for it (`CAPABILITY_EXPORTS`).
 */
export const PluginCapabilityEnum = z.enum([
  'LLM_PROVIDER',          // Chat models: the provider export's `text` part
  'EMBEDDING_PROVIDER',    // Embeddings: the provider export's `embedding` part
  'IMAGE_PROVIDER',        // Image generation: the provider export's `image` part
  'TOOL_PROVIDER',         // LLM tools (e.g., curl, MCP)
  'SEARCH_PROVIDER',       // Web search backend for the built-in search_web tool
  'MODERATION_PROVIDER',   // Content moderation, exported as `moderationPlugin`
  'SYSTEM_PROMPT',         // System prompt templates for characters
  'API_ROUTES',            // API routes, declared in the manifest's `apiRoutes`
]);

export type PluginCapability = z.infer<typeof PluginCapabilityEnum>;

// ============================================================================
// SUB-SCHEMAS
// ============================================================================

/**
 * Author information
 */
export const PluginAuthorSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.email().optional(),
  url: z.url().optional(),
});

export type PluginAuthor = z.infer<typeof PluginAuthorSchema>;

/**
 * API route configuration
 */
export const APIRouteSchema = z.object({
  /** Route path (e.g., "/api/plugin/my-route") */
  path: z.string().regex(/^\/api\//),
  /** HTTP methods supported */
  methods: z.array(z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])).min(1),
  /** Handler file path (relative to plugin root) */
  handler: z.string(),
  /** Whether authentication is required */
  requiresAuth: z.boolean().default(true),
  /** Description of what the route does */
  description: z.string().optional(),
});

export type APIRoute = z.infer<typeof APIRouteSchema>;

/**
 * Permission requirements
 */
export const PermissionsSchema = z.object({
  /** File system access paths (relative to data directory) */
  fileSystem: z.array(z.string()).default([]),
  /** Network access (domains/URLs the plugin needs to access) */
  network: z.array(z.string()).default([]),
  /** Environment variables the plugin needs */
  environment: z.array(z.string()).default([]),
  /** Whether the plugin needs database access */
  database: z.boolean().default(false),
  /** Whether the plugin needs user data access */
  userData: z.boolean().default(false),
});

export type Permissions = z.infer<typeof PermissionsSchema>;

/**
 * Configuration schema definition
 */
export const ConfigSchemaSchema = z.object({
  /** Configuration key */
  key: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
  /** Display label */
  label: z.string().min(1).max(100),
  /** Input type */
  type: z.enum(['text', 'number', 'boolean', 'select', 'textarea', 'password', 'url', 'email']),
  /** Default value */
  default: z.unknown().optional(),
  /** Whether the field is required */
  required: z.boolean().default(false),
  /** Help text */
  description: z.string().optional(),
  /** Options for select type */
  options: z.array(z.object({
    label: z.string(),
    value: z.unknown(),
  })).optional(),
  /** Validation pattern (regex) */
  pattern: z.string().optional(),
  /** Minimum value (for number type) */
  min: z.number().optional(),
  /** Maximum value (for number type) */
  max: z.number().optional(),
  /**
   * The value is a secret (a credential, or a blob that contains one). Secret
   * fields — and every `password` field — are removed from exports and
   * backups. Use it on fields whose input type is not `password`.
   */
  secret: z.boolean().optional(),
});

export type ConfigSchema = z.infer<typeof ConfigSchemaSchema>;

/**
 * Provider configuration schema
 *
 * Defines the configuration for LLM/service provider plugins.
 * This schema is used by provider plugins (e.g., OpenAI, Anthropic) to declare
 * their provider identity and supported features.
 */
export const ProviderConfigSchema = z.object({
  /** Internal identifier for the provider (e.g., 'OPENAI', 'ANTHROPIC') */
  providerName: z.string().regex(/^[A-Z][A-Z0-9_]*$/),

  /** Human-readable display name (e.g., 'OpenAI', 'Anthropic') */
  displayName: z.string().min(1).max(100),

  /** Short description of the provider */
  description: z.string().min(1).max(500),

  /** 2-4 character abbreviation for use in icons/badges (e.g., 'OAI', 'ANT') */
  abbreviation: z.string().min(2).max(4).regex(/^[A-Z0-9]+$/),


  /** Whether the provider requires an API key */
  requiresApiKey: z.boolean().default(true),

  /**
   * Whether the provider *may* hold an API key at all. Omitted means "same
   * answer as `requiresApiKey`", which is correct for every provider that is
   * wholly hosted or wholly local; OpenAI-Compatible is the one that spans both
   * and declares `false` / `true`. See lib/llm/api-key-support.ts (Bug 81).
   */
  acceptsApiKey: z.boolean().optional(),

  /** Whether the provider requires a custom base URL */
  requiresBaseUrl: z.boolean().default(false),

  /**
   * Whether the provider runs on the user's own machine (a local model
   * server such as Ollama or llama.cpp): free, slower, and serving whatever
   * model is loaded. Omitted means `false`.
   */
  runsLocally: z.boolean().optional(),

  /**
   * The most output tokens (`max_tokens`) the provider's API accepts on any
   * model. The plugin clamps its requests to it; the host's startup check
   * (`lib/startup/check-profile-output-ceilings.ts`) warns about connection
   * profiles set above it. Omit when the provider has no single ceiling.
   */
  maxOutputTokens: z.number().int().positive().optional(),

  /** Custom label for the API key field (defaults to 'API Key') */
  apiKeyLabel: z.string().min(1).max(100).optional(),

  /** Custom label for the base URL field (defaults to 'Base URL') */
  baseUrlLabel: z.string().min(1).max(100).optional(),

  /** Default base URL for the provider (if customizable) */
  baseUrlDefault: z.url().optional(),

  /** Capabilities supported by this provider */
  capabilities: z.object({
    /** Supports chat/completion endpoints */
    chat: z.boolean().default(true).optional(),
    /** Supports image generation */
    imageGeneration: z.boolean().default(false).optional(),
    /** Supports embeddings */
    embeddings: z.boolean().default(false).optional(),
    /** Supports web search */
    webSearch: z.boolean().default(false).optional(),
  }).optional(),

  /** File attachment support configuration */
  attachmentSupport: z.object({
    /** Whether attachments are supported */
    supported: z.boolean().default(false),
    /** List of supported MIME types (e.g., ['image/jpeg', 'application/pdf']) */
    mimeTypes: z.array(z.string()).default([]),
    /** Description of attachment support */
    description: z.string().optional(),
  }).optional(),
});

export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

/**
 * Tool plugin configuration schema
 *
 * Defines the configuration for tool plugins that provide LLM tools.
 * Tool plugins use the TOOL_PROVIDER capability and provide tools
 * that can be called by LLMs during chat interactions.
 */
export const ToolConfigSchema = z.object({
  /** Tool name used in LLM function calls (lowercase with underscores) */
  toolName: z.string().regex(/^[a-z][a-z0-9_]*$/).min(1).max(50).describe('Tool name for LLM function calls'),

  /** Human-readable display name */
  displayName: z.string().min(1).max(100).describe('Display name for UI'),

  /** Tool description for LLM to understand when to use it */
  description: z.string().min(1).max(1000).describe('Description for LLM'),

  /** Whether the tool requires user configuration before use (e.g., API keys, allowlists) */
  requiresConfiguration: z.boolean().default(false).describe('Whether user must configure before use'),

  /** Whether the tool is enabled by default when the plugin is installed */
  enabledByDefault: z.boolean().default(true).describe('Whether tool is enabled by default'),
});

export type ToolConfig = z.infer<typeof ToolConfigSchema>;

/**
 * Search provider plugin configuration schema
 *
 * Defines the configuration for web search provider plugins.
 * These plugins use the SEARCH_PROVIDER capability and provide
 * backends for the built-in `search_web` tool.
 */
export const SearchProviderConfigSchema = z.object({
  /** Internal identifier for the search provider (e.g., 'SERPER', 'BING') */
  providerName: z.string().regex(/^[A-Z][A-Z0-9_]*$/),

  /** Human-readable display name (e.g., 'Serper Web Search') */
  displayName: z.string().min(1).max(100),

  /** Short description of the search provider */
  description: z.string().min(1).max(500),

  /** 2-4 character abbreviation for use in icons/badges (e.g., 'SRP', 'BNG') */
  abbreviation: z.string().min(2).max(4).regex(/^[A-Z0-9]+$/),


  /** Whether the search provider requires an API key */
  requiresApiKey: z.boolean().default(true),

  /** Custom label for the API key field */
  apiKeyLabel: z.string().min(1).max(100).optional(),

  /** Whether the search provider requires a custom base URL */
  requiresBaseUrl: z.boolean().default(false),

  /** Default base URL for the search provider (if customizable) */
  baseUrlDefault: z.url().optional(),
});

export type SearchProviderConfig = z.infer<typeof SearchProviderConfigSchema>;

/**
 * Moderation provider plugin configuration schema
 *
 * Defines the configuration for content moderation provider plugins.
 * These plugins use the MODERATION_PROVIDER capability and provide
 * content classification backends (e.g., OpenAI moderation endpoint).
 */
export const ModerationProviderConfigSchema = z.object({
  /** Internal identifier for the moderation provider (e.g., 'OPENAI') */
  providerName: z.string().regex(/^[A-Z][A-Z0-9_]*$/),

  /** Human-readable display name (e.g., 'OpenAI Moderation') */
  displayName: z.string().min(1).max(100),

  /** Short description of the moderation provider */
  description: z.string().min(1).max(500),

  /** 2-4 character abbreviation for use in icons/badges (e.g., 'OAI') */
  abbreviation: z.string().min(2).max(4).regex(/^[A-Z0-9]+$/),


  /** Whether the moderation provider requires an API key */
  requiresApiKey: z.boolean().default(true),

  /** Custom label for the API key field */
  apiKeyLabel: z.string().min(1).max(100).optional(),

  /** Whether the moderation provider requires a custom base URL */
  requiresBaseUrl: z.boolean().default(false),

  /** Default base URL for the moderation provider (if customizable) */
  baseUrlDefault: z.url().optional(),
});

export type ModerationProviderConfig = z.infer<typeof ModerationProviderConfigSchema>;

/**
 * System prompt plugin configuration schema
 *
 * Defines the manifest-level metadata for system prompt plugins.
 * The actual prompt content is provided by the plugin module export,
 * not the manifest (since prompts contain long-form markdown content).
 */
export const SystemPromptConfigSchema = z.object({
  /** How many system prompts this plugin provides */
  promptCount: z.number().int().min(1).describe('Number of system prompts provided'),

  /** Short description of the prompt collection */
  description: z.string().max(500).optional().describe('Description of the prompt collection'),

  /** Tags for categorization */
  tags: z.array(z.string()).default([]).optional().describe('Tags for categorization'),
});

export type SystemPromptConfig = z.infer<typeof SystemPromptConfigSchema>;

// ============================================================================
// MAIN MANIFEST SCHEMA
// ============================================================================

/** A semantic version, with an optional prerelease and build. */
const SEMVER = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;

/**
 * Complete plugin manifest schema (contract 1)
 */
export const PluginManifestSchema = z.strictObject({
  // ===== JSON SCHEMA REFERENCE =====
  /** JSON Schema reference (for IDE support) */
  $schema: z.string().optional(),

  // ===== CONTRACT =====
  /**
   * The plugin contract the plugin was built against. Written by the build
   * (`stampManifest`), never by hand. A manifest without it was built for an
   * older contract.
   */
  contract: z.int().positive().optional(),

  /** The `@quilltap/plugin-sdk` version the plugin was built against. Written by the build. */
  sdkVersion: z.string().regex(SEMVER).optional(),

  // ===== BASIC METADATA =====
  /** Plugin package name (must start with 'qtap-plugin-' or '@scope/qtap-plugin-') */
  name: z.string().regex(/^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9-]+$/),

  /** Display title */
  title: z.string().min(1).max(100),

  /** Plugin description */
  description: z.string().min(1).max(500),

  /** Semantic version */
  version: z.string().regex(SEMVER),

  /** Author information */
  author: z.union([z.string(), PluginAuthorSchema]),

  /** License (SPDX identifier) */
  license: z.string().default('MIT'),

  /** Main entry point (the built JavaScript file) */
  main: z.string().default('index.js'),

  /** Homepage URL */
  homepage: z.url().optional(),

  /** Repository URL */
  repository: z.union([
    z.url(),
    z.strictObject({
      type: z.string(),
      url: z.url(),
      directory: z.string().optional(),
    }),
  ]).optional(),

  /** Bug tracker URL */
  bugs: z.union([
    z.url(),
    z.strictObject({
      url: z.url(),
      email: z.email().optional(),
    }),
  ]).optional(),

  // ===== CAPABILITIES =====
  /** What the plugin provides */
  capabilities: z.array(PluginCapabilityEnum).default([]),

  // ===== EXTENSIONS =====
  /** API routes provided (capability API_ROUTES) */
  apiRoutes: z.array(APIRouteSchema).default([]).optional(),

  // ===== CONFIGURATION =====
  /** Configuration schema for the plugin */
  configSchema: z.array(ConfigSchemaSchema).default([]).optional(),

  /** Default configuration values */
  defaultConfig: z.record(z.string(), z.unknown()).default({}).optional(),

  /** Provider configuration (for LLM, image and embedding provider plugins) */
  providerConfig: ProviderConfigSchema.optional(),

  /** Tool configuration (for TOOL_PROVIDER capability plugins) */
  toolConfig: ToolConfigSchema.optional(),

  /** Search provider configuration (for SEARCH_PROVIDER capability plugins) */
  searchProviderConfig: SearchProviderConfigSchema.optional(),

  /** Moderation provider configuration (for MODERATION_PROVIDER capability plugins) */
  moderationProviderConfig: ModerationProviderConfigSchema.optional(),

  /** System prompt configuration (for SYSTEM_PROMPT capability plugins) */
  systemPromptConfig: SystemPromptConfigSchema.optional(),

  // ===== PERMISSIONS =====
  /** What the plugin says it needs: shown to the user, not enforced */
  permissions: PermissionsSchema.default({
    fileSystem: [],
    network: [],
    environment: [],
    database: false,
    userData: false,
  }).optional(),

  // ===== METADATA =====
  /** Keywords for search/discovery */
  keywords: z.array(z.string()).default([]),

  /** Icon file path (relative to plugin root) */
  icon: z.string().optional(),

  /** Screenshots (URLs or file paths) */
  screenshots: z.array(z.string()).default([]).optional(),

  /** Plugin category */
  category: z.enum([
    'PROVIDER',
    'THEME',
    'TEMPLATE',
    'INTEGRATION',
    'UTILITY',
    'ENHANCEMENT',
    'DATABASE',
    'STORAGE',
    'AUTHENTICATION',
    'TOOLS',
    'OTHER',
  ]).default('OTHER').optional(),

  /** Whether the plugin is enabled by default */
  enabledByDefault: z.boolean().default(false).optional(),

  /** Plugin status */
  status: z.enum(['STABLE', 'BETA', 'ALPHA', 'DEPRECATED']).default('STABLE').optional(),
});

/** A manifest as the host holds it, after validation (defaults applied). */
export type PluginManifest = z.output<typeof PluginManifestSchema>;

/** A manifest as written in `manifest.json` (fields with defaults may be left out). */
export type PluginManifestInput = z.input<typeof PluginManifestSchema>;

// ============================================================================
// VALIDATION HELPERS
// ============================================================================

/**
 * Validate a plugin manifest.
 * @param data - The manifest data to validate
 * @returns Validated and typed manifest
 * @throws ZodError if validation fails
 */
export function validateManifest(data: unknown): PluginManifest {
  return PluginManifestSchema.parse(data);
}

/**
 * Validate a plugin manifest, returning errors instead of throwing.
 * @param data - The manifest data to validate
 * @returns Success or error result
 */
export function safeValidateManifest(data: unknown):
  { success: true; data: PluginManifest } |
  { success: false; errors: z.ZodError } {
  const result = PluginManifestSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return { success: false, errors: result.error };
}
