/**
 * The instance's settings: its user, keys, profiles, templates, tags and plugin configuration.
 *
 * @module lib/database/tables/settings
 */

import { UserSchema } from '@/lib/schemas/auth.types';
import { ProviderModelSchema } from '@/lib/schemas/model.types';
import { PluginConfigSchema } from '@/lib/schemas/plugin-config.types';
import {
  ApiKeySchema,
  ConnectionProfileSchema,
  EmbeddingProfileSchema,
  ImageProfileSchema,
} from '@/lib/schemas/profile.types';
import { TagSchema } from '@/lib/schemas/tag.types';
import { PromptTemplateSchema, RoleplayTemplateSchema } from '@/lib/schemas/template.types';
import { TextReplacementRuleSchema } from '@/lib/schemas/text-replacement.types';
import { defineRawTable, defineTable } from './define-table';

export const instanceSettings = defineRawTable({
  name: 'instance_settings',
  database: 'main',
  columns: ['key', 'value'],
});

export const users = defineTable({
  name: 'users',
  database: 'main',
  schema: UserSchema,
});

export const apiKeys = defineTable({
  name: 'api_keys',
  database: 'main',
  schema: ApiKeySchema,
  extraColumns: ['userId'],
});

export const connectionProfiles = defineTable({
  name: 'connection_profiles',
  database: 'main',
  schema: ConnectionProfileSchema,
  extraColumns: ['userId'],
});

export const embeddingProfiles = defineTable({
  name: 'embedding_profiles',
  database: 'main',
  schema: EmbeddingProfileSchema,
  extraColumns: ['userId'],
});

export const imageProfiles = defineTable({
  name: 'image_profiles',
  database: 'main',
  schema: ImageProfileSchema,
  extraColumns: ['userId'],
});

export const providerModels = defineTable({
  name: 'provider_models',
  database: 'main',
  schema: ProviderModelSchema,
});

export const pluginConfigs = defineTable({
  name: 'plugin_configs',
  database: 'main',
  schema: PluginConfigSchema,
  extraColumns: ['userId'],
});

export const promptTemplates = defineTable({
  name: 'prompt_templates',
  database: 'main',
  schema: PromptTemplateSchema,
  extraColumns: ['userId'],
});

export const roleplayTemplates = defineTable({
  name: 'roleplay_templates',
  database: 'main',
  schema: RoleplayTemplateSchema,
  extraColumns: ['userId'],
});

export const tags = defineTable({
  name: 'tags',
  database: 'main',
  schema: TagSchema,
  extraColumns: ['userId'],
});

export const textReplacementRules = defineTable({
  name: 'text_replacement_rules',
  database: 'main',
  schema: TextReplacementRuleSchema,
});

export const SETTINGS_TABLES = [
  instanceSettings,
  users,
  apiKeys,
  connectionProfiles,
  embeddingProfiles,
  imageProfiles,
  providerModels,
  pluginConfigs,
  promptTemplates,
  roleplayTemplates,
  tags,
  textReplacementRules,
] as const;
