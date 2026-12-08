/**
 * Plugin Manifest Schema
 *
 * The host's door to the plugin manifest of the plugin contract. The schema
 * itself is defined once, in `@quilltap/plugin-sdk` (contract 1): the host
 * validates with it, `scripts/generate-plugin-manifest-schema.ts` publishes
 * it as `public/schemas/plugin-manifest.schema.json`, and plugin authors type
 * their manifests with it. A manifest without a `contract` field (contract 0)
 * is read by `lib/plugins/legacy-contract.ts` instead, during the transition.
 */

export {
  PluginManifestSchema,
  PluginCapabilityEnum,
  PluginAuthorSchema,
  APIRouteSchema,
  PermissionsSchema,
  ConfigSchemaSchema,
  ProviderConfigSchema,
  ToolConfigSchema,
  SearchProviderConfigSchema,
  ModerationProviderConfigSchema,
  SystemPromptConfigSchema,
  validateManifest,
  safeValidateManifest,
} from '@quilltap/plugin-sdk';

export type {
  PluginManifest,
  PluginManifestInput,
  PluginCapability,
  PluginAuthor,
  APIRoute,
  Permissions,
  ConfigSchema,
  ProviderConfig,
  ToolConfig,
  SearchProviderConfig,
  ModerationProviderConfig,
  SystemPromptConfig,
} from '@quilltap/plugin-sdk';
