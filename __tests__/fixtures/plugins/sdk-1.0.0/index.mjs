import { z } from 'zod';

// src/contract/providers/embedding.ts
function isLocalEmbeddingProvider(provider) {
  return "fitCorpus" in provider && "loadState" in provider && "getState" in provider;
}
var PluginCapabilityEnum = z.enum([
  "LLM_PROVIDER",
  // Chat models: the provider export's `text` part
  "EMBEDDING_PROVIDER",
  // Embeddings: the provider export's `embedding` part
  "IMAGE_PROVIDER",
  // Image generation: the provider export's `image` part
  "TOOL_PROVIDER",
  // LLM tools (e.g., curl, MCP)
  "SEARCH_PROVIDER",
  // Web search backend for the built-in search_web tool
  "MODERATION_PROVIDER",
  // Content moderation, exported as `moderationPlugin`
  "SYSTEM_PROMPT",
  // System prompt templates for characters
  "API_ROUTES"
  // API routes, declared in the manifest's `apiRoutes`
]);
var PluginAuthorSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.email().optional(),
  url: z.url().optional()
});
var APIRouteSchema = z.object({
  /** Route path (e.g., "/api/plugin/my-route") */
  path: z.string().regex(/^\/api\//),
  /** HTTP methods supported */
  methods: z.array(z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"])).min(1),
  /** Handler file path (relative to plugin root) */
  handler: z.string(),
  /** Whether authentication is required */
  requiresAuth: z.boolean().default(true),
  /** Description of what the route does */
  description: z.string().optional()
});
var PermissionsSchema = z.object({
  /** File system access paths (relative to data directory) */
  fileSystem: z.array(z.string()).default([]),
  /** Network access (domains/URLs the plugin needs to access) */
  network: z.array(z.string()).default([]),
  /** Environment variables the plugin needs */
  environment: z.array(z.string()).default([]),
  /** Whether the plugin needs database access */
  database: z.boolean().default(false),
  /** Whether the plugin needs user data access */
  userData: z.boolean().default(false)
});
var ConfigSchemaSchema = z.object({
  /** Configuration key */
  key: z.string().regex(/^[a-z][a-zA-Z0-9]*$/),
  /** Display label */
  label: z.string().min(1).max(100),
  /** Input type */
  type: z.enum(["text", "number", "boolean", "select", "textarea", "password", "url", "email"]),
  /** Default value */
  default: z.unknown().optional(),
  /** Whether the field is required */
  required: z.boolean().default(false),
  /** Help text */
  description: z.string().optional(),
  /** Options for select type */
  options: z.array(z.object({
    label: z.string(),
    value: z.unknown()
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
  secret: z.boolean().optional()
});
var ProviderConfigSchema = z.object({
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
    webSearch: z.boolean().default(false).optional()
  }).optional(),
  /** File attachment support configuration */
  attachmentSupport: z.object({
    /** Whether attachments are supported */
    supported: z.boolean().default(false),
    /** List of supported MIME types (e.g., ['image/jpeg', 'application/pdf']) */
    mimeTypes: z.array(z.string()).default([]),
    /** Description of attachment support */
    description: z.string().optional()
  }).optional()
});
var ToolConfigSchema = z.object({
  /** Tool name used in LLM function calls (lowercase with underscores) */
  toolName: z.string().regex(/^[a-z][a-z0-9_]*$/).min(1).max(50).describe("Tool name for LLM function calls"),
  /** Human-readable display name */
  displayName: z.string().min(1).max(100).describe("Display name for UI"),
  /** Tool description for LLM to understand when to use it */
  description: z.string().min(1).max(1e3).describe("Description for LLM"),
  /** Whether the tool requires user configuration before use (e.g., API keys, allowlists) */
  requiresConfiguration: z.boolean().default(false).describe("Whether user must configure before use"),
  /** Whether the tool is enabled by default when the plugin is installed */
  enabledByDefault: z.boolean().default(true).describe("Whether tool is enabled by default")
});
var SearchProviderConfigSchema = z.object({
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
  baseUrlDefault: z.url().optional()
});
var ModerationProviderConfigSchema = z.object({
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
  baseUrlDefault: z.url().optional()
});
var SystemPromptConfigSchema = z.object({
  /** How many system prompts this plugin provides */
  promptCount: z.number().int().min(1).describe("Number of system prompts provided"),
  /** Short description of the prompt collection */
  description: z.string().max(500).optional().describe("Description of the prompt collection"),
  /** Tags for categorization */
  tags: z.array(z.string()).default([]).optional().describe("Tags for categorization")
});
var SEMVER = /^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;
var PluginManifestSchema = z.strictObject({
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
  license: z.string().default("MIT"),
  /** Main entry point (the built JavaScript file) */
  main: z.string().default("index.js"),
  /** Homepage URL */
  homepage: z.url().optional(),
  /** Repository URL */
  repository: z.union([
    z.url(),
    z.strictObject({
      type: z.string(),
      url: z.url(),
      directory: z.string().optional()
    })
  ]).optional(),
  /** Bug tracker URL */
  bugs: z.union([
    z.url(),
    z.strictObject({
      url: z.url(),
      email: z.email().optional()
    })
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
    userData: false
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
    "PROVIDER",
    "THEME",
    "TEMPLATE",
    "INTEGRATION",
    "UTILITY",
    "ENHANCEMENT",
    "DATABASE",
    "STORAGE",
    "AUTHENTICATION",
    "TOOLS",
    "OTHER"
  ]).default("OTHER").optional(),
  /** Whether the plugin is enabled by default */
  enabledByDefault: z.boolean().default(false).optional(),
  /** Plugin status */
  status: z.enum(["STABLE", "BETA", "ALPHA", "DEPRECATED"]).default("STABLE").optional()
});
function validateManifest(data) {
  return PluginManifestSchema.parse(data);
}
function safeValidateManifest(data) {
  const result = PluginManifestSchema.safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  return { success: false, errors: result.error };
}

// src/contract/version.generated.ts
var SDK_VERSION = "1.0.0";

// src/contract/version.ts
var CONTRACT_VERSION = 1;
var SDK_PACKAGE = "@quilltap/plugin-sdk";
function stampManifest(manifest) {
  return { ...manifest, contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION };
}
function stampPackageJson(pkg) {
  const existing = pkg.quilltap;
  const quilltap = existing && typeof existing === "object" ? existing : {};
  return { ...pkg, quilltap: { ...quilltap, contract: CONTRACT_VERSION, sdkVersion: SDK_VERSION } };
}
function versionTriple(version) {
  if (typeof version !== "string") return null;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}
function isAbove(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}
function assessContract(stamp, hostSdkVersion = SDK_VERSION) {
  const name = typeof stamp.name === "string" && stamp.name ? stamp.name : "This plugin";
  if (stamp.contract === void 0 || stamp.contract === null) {
    return {
      ok: false,
      code: "CONTRACT_MISSING",
      message: `${name} was built for an older Quilltap plugin contract. Rebuild it against ${SDK_PACKAGE} (contract ${CONTRACT_VERSION}).`
    };
  }
  if (stamp.contract !== CONTRACT_VERSION) {
    const theirs = String(stamp.contract);
    const newer = typeof stamp.contract === "number" && stamp.contract > CONTRACT_VERSION;
    return {
      ok: false,
      code: "CONTRACT_MISMATCH",
      message: newer ? `${name} was built for plugin contract ${theirs}; this Quilltap loads contract ${CONTRACT_VERSION}. Update Quilltap.` : `${name} was built for plugin contract ${theirs}; this Quilltap loads contract ${CONTRACT_VERSION}. Rebuild it against ${SDK_PACKAGE} ${CONTRACT_VERSION}.x.`
    };
  }
  const built = versionTriple(stamp.sdkVersion);
  const host = versionTriple(hostSdkVersion);
  if (built && host && isAbove(built, host)) {
    return {
      ok: false,
      code: "SDK_TOO_NEW",
      message: `${name} needs ${SDK_PACKAGE} ${String(stamp.sdkVersion)}; this Quilltap provides ${hostSdkVersion}. Update Quilltap.`
    };
  }
  return { ok: true };
}

// src/contract/host-provided.ts
var HOST_PROVIDED_MODULES = [
  "@quilltap/plugin-sdk",
  "@quilltap/plugin-sdk/runtime",
  "@quilltap/plugin-sdk/openai-compatible",
  "zod"
];
function isHostProvidedModule(request) {
  if (HOST_PROVIDED_MODULES.includes(request)) return true;
  return request.startsWith("zod/");
}

// src/contract/capabilities.ts
var CAPABILITY_EXPORTS = {
  LLM_PROVIDER: "plugin",
  EMBEDDING_PROVIDER: "plugin",
  IMAGE_PROVIDER: "plugin",
  TOOL_PROVIDER: "plugin",
  SEARCH_PROVIDER: "plugin",
  MODERATION_PROVIDER: "moderationPlugin",
  SYSTEM_PROMPT: "plugin",
  API_ROUTES: null
};
var REQUIRED_MEMBERS = {
  LLM_PROVIDER: ["metadata", "config", "validateApiKey", "text"],
  EMBEDDING_PROVIDER: ["metadata", "config", "validateApiKey", "embedding"],
  IMAGE_PROVIDER: ["metadata", "config", "validateApiKey", "image"],
  TOOL_PROVIDER: ["metadata", "getToolDefinitions", "executeByName", "validateInput", "formatResults"],
  SEARCH_PROVIDER: ["metadata", "config", "executeSearch", "formatResults"],
  MODERATION_PROVIDER: ["metadata", "config", "moderate"],
  SYSTEM_PROMPT: ["metadata", "prompts"],
  API_ROUTES: []
};
var FUNCTION_MEMBERS = /* @__PURE__ */ new Set([
  "validateApiKey",
  "getToolDefinitions",
  "executeByName",
  "validateInput",
  "formatResults",
  "executeSearch",
  "moderate"
]);
var PROVIDER_PART_FUNCTIONS = {
  text: ["createProvider", "getAvailableModels"],
  image: ["createProvider"],
  embedding: ["createProvider"]
};
function readModuleExport(pluginModule, exportName) {
  if (!pluginModule || typeof pluginModule !== "object" && typeof pluginModule !== "function") return void 0;
  const mod = pluginModule;
  const direct = mod[exportName];
  if (direct !== void 0) return direct;
  const fallback = mod.default;
  return fallback && typeof fallback === "object" ? fallback[exportName] : void 0;
}
function checkExportShape(capability, pluginModule) {
  const exportName = CAPABILITY_EXPORTS[capability];
  if (exportName === null) return { ok: true };
  const exported = readModuleExport(pluginModule, exportName);
  if (!exported || typeof exported !== "object") {
    return { ok: false, error: `${capability} needs an exported \`${exportName}\` object; the module has none.` };
  }
  const record = exported;
  for (const member of REQUIRED_MEMBERS[capability]) {
    const value = record[member];
    if (FUNCTION_MEMBERS.has(member)) {
      if (typeof value !== "function") {
        return { ok: false, error: `${capability}: \`${exportName}.${member}\` must be a function.` };
      }
    } else if (value === void 0 || value === null) {
      return { ok: false, error: `${capability}: \`${exportName}.${member}\` is missing.` };
    }
  }
  for (const [part, functions] of Object.entries(PROVIDER_PART_FUNCTIONS)) {
    if (!REQUIRED_MEMBERS[capability].includes(part)) continue;
    const value = record[part];
    if (typeof value !== "object") {
      return { ok: false, error: `${capability}: \`${exportName}.${part}\` must be an object.` };
    }
    for (const fn of functions) {
      if (typeof value[fn] !== "function") {
        return { ok: false, error: `${capability}: \`${exportName}.${part}.${fn}\` must be a function.` };
      }
    }
  }
  if (capability === "SYSTEM_PROMPT" && !Array.isArray(record.prompts)) {
    return { ok: false, error: "SYSTEM_PROMPT: `plugin.prompts` must be an array." };
  }
  return { ok: true };
}

// src/contract/errors.ts
var PLUGIN_ERROR_CODES = {
  /** The provider declined the request on content-moderation grounds. */
  MODERATION_REJECTED: "MODERATION_REJECTED",
  /** The API key was refused (missing, wrong, revoked, without permission). */
  AUTH: "AUTH",
  /** The provider rate-limited the request. */
  RATE_LIMIT: "RATE_LIMIT",
  /** The requested model does not exist or is not available to this key. */
  MODEL_NOT_FOUND: "MODEL_NOT_FOUND",
  /** The provider could not be reached, or the connection failed. */
  NETWORK: "NETWORK"
};

// src/contract/host-services.ts
var HOST_SERVICE_GLOBALS = {
  createLogger: "__quilltap_logger_factory",
  appVersion: "__quilltap_app_version",
  isReservedToolName: "__quilltap_is_reserved_tool_name",
  safeFetch: "__quilltap_safe_fetch"
};
var SERVICE_NAMES = Object.keys(HOST_SERVICE_GLOBALS);
function hostGlobals() {
  return globalThis;
}
function provideHostServices(services) {
  const globals = hostGlobals();
  for (const name of SERVICE_NAMES) {
    if (name in services) {
      globals[HOST_SERVICE_GLOBALS[name]] = services[name];
    }
  }
}
function withdrawHostServices() {
  const globals = hostGlobals();
  for (const name of SERVICE_NAMES) {
    globals[HOST_SERVICE_GLOBALS[name]] = void 0;
  }
}
function readHostServices() {
  const globals = hostGlobals();
  const services = {};
  const createLogger = globals[HOST_SERVICE_GLOBALS.createLogger];
  if (typeof createLogger === "function") {
    services.createLogger = createLogger;
  }
  const appVersion = globals[HOST_SERVICE_GLOBALS.appVersion];
  if (typeof appVersion === "string") {
    services.appVersion = appVersion;
  }
  const isReservedToolName = globals[HOST_SERVICE_GLOBALS.isReservedToolName];
  if (typeof isReservedToolName === "function") {
    services.isReservedToolName = isReservedToolName;
  }
  const safeFetch = globals[HOST_SERVICE_GLOBALS.safeFetch];
  if (typeof safeFetch === "function") {
    services.safeFetch = safeFetch;
  }
  return services;
}

export { APIRouteSchema, CAPABILITY_EXPORTS, CONTRACT_VERSION, ConfigSchemaSchema, HOST_PROVIDED_MODULES, ModerationProviderConfigSchema, PLUGIN_ERROR_CODES, PermissionsSchema, PluginAuthorSchema, PluginCapabilityEnum, PluginManifestSchema, ProviderConfigSchema, SDK_VERSION, SearchProviderConfigSchema, SystemPromptConfigSchema, ToolConfigSchema, assessContract, checkExportShape, isHostProvidedModule, isLocalEmbeddingProvider, provideHostServices, readHostServices, readModuleExport, safeValidateManifest, stampManifest, stampPackageJson, validateManifest, withdrawHostServices };
//# sourceMappingURL=index.mjs.map
//# sourceMappingURL=index.mjs.map