/**
 * The instance-settings key registry.
 *
 * Every key of `instance_settings` is declared here, once, with its schema,
 * its default and its class (refactor 4.17 spec 6, §5.1). The record is total
 * over {@link InstanceSettingKey}: a key missing here is a type error.
 *
 *  - `preference`: the 25 keys the `chat_settings` row folds into. Each is a
 *    column of the row under the same name, or (`display`, `composer`,
 *    `pascal`) a group of columns whose fields keep their column names.
 *  - `setting`: the instance settings that already live in keys and travel in
 *    an Instance Settings export.
 *  - `state`: this instance's own bookkeeping (store pointers, timing, the
 *    version tripwire, one-shot upgrade markers). Never exported. A key that
 *    is not in the registry is treated as `state`.
 *
 * `InstanceSettingsSchema` — the flat object `getInstanceSettings()` returns,
 * in `lib/schemas/settings.types.ts` — holds the one copy of each preference
 * field's schema and default. A one-column key's schema is its field's; a
 * group key's schema picks its fields. Every field belongs to exactly one key
 * (`key-registry.test.ts`).
 *
 * Pure: schemas only, no database, no logger.
 *
 * @module instance-settings/keys
 */

import { z } from 'zod';
import {
  BrahmaConsoleSettingsSchema,
  CalliopeSettingsSchema,
  HistorySettingsSchema,
  CharacterGenerationSettingsSchema,
  CharacterLogSettingsSchema,
  ChatParallelCallsSettingsSchema,
  ComposerSettingsSchema,
  DEFAULT_BRAHMA_MAX_AGENT_TURNS,
  DEFAULT_CALLIOPE_MAX_AGENT_TURNS,
  DEFAULT_CONCIERGE_SETTINGS,
  DataRetentionSettingsSchema,
  DisplaySettingsSchema,
  InstanceSettingsSchema,
  type InstanceSettings,
  MemoryConsolidationSettingsSchema,
  MemoryExtractionLimitsSchema,
  MemoryExtractionModeSettingsSchema,
  MemoryMaintenanceSettingsSchema,
  MemoryRecallSettingsSchema,
  PascalSettingsSchema,
  TabooSettingsSchema,
  WebSearchSettingsSchema,
} from '@/lib/schemas/settings.types';

// ============================================================================
// Key names
// ============================================================================

/** Preference keys that hold one row column each, under the column's name. */
export const PREFERENCE_VALUE_KEYS = [
  'tagStyles',
  'cheapLLMSettings',
  'themePreference',
  'dynamicBackgrounds',
  'defaultTimestampConfig',
  'memoryCascadePreferences',
  'autonomousRoomSettings',
  'tokenDisplaySettings',
  'contextCompressionSettings',
  'llmLoggingSettings',
  'agentModeSettings',
  'coreWhisper',
  'thinkingDisplay',
  'answerConfirmationSettings',
  'smartTypographySettings',
  'storyBackgroundsSettings',
  'wardrobeImageSettings',
  'conciergeSettings',
  'autoLockSettings',
  'timezone',
  'defaultRoleplayTemplateId',
  'imageDescriptionProfileId',
] as const;

/** Preference keys that each hold a family of row columns. */
export const PREFERENCE_GROUP_KEYS = ['display', 'composer', 'pascal'] as const;

export const PREFERENCE_KEYS = [...PREFERENCE_VALUE_KEYS, ...PREFERENCE_GROUP_KEYS] as const;

export const SETTING_KEYS = [
  'memoryExtractionLimits',
  'memoryRecall',
  'memoryConsolidation',
  'memoryExtractionMode',
  'memoryMaintenance',
  'dataRetention',
  'brahmaConsole',
  'calliope',
  'history',
  'taboo',
  'characterGeneration',
  'chatParallelCalls',
  'webSearch',
  'maxConcurrentJobs',
  'characterLog',
] as const;

export const STATE_KEYS = [
  'lanternBackgroundsMountPointId',
  'userUploadsMountPointId',
  'generalMountPointId',
  'lastMaintenanceSweepAt',
  'highest_app_version',
  'builtInRoleplayTemplateRekeys',
  'headshoulders_backfill_enqueued_v1',
  'shared_wardrobe_moved_to_general_v1',
  'wardrobe_folder_migrated_v1',
  'commonplace_mirrors_rewritten_v2',
  'commonplace_files_owed_v1',
  'summary_removals_owed_v1',
  'store_builds_v1',
  'restore_unfinished_v1',
  'woken_memories_repaired_v1',
  'fileReferenceRetarget',
  'fileReferenceSweepArchive',
  'workspaceScopeId',
  'consoleUploads',
] as const;

export type PreferenceValueKey = (typeof PREFERENCE_VALUE_KEYS)[number];
export type PreferenceGroupKey = (typeof PREFERENCE_GROUP_KEYS)[number];
export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];
export type SettingKey = (typeof SETTING_KEYS)[number];
export type StateKey = (typeof STATE_KEYS)[number];
export type InstanceSettingKey = PreferenceKey | SettingKey | StateKey;

// ============================================================================
// The flat settings object
// ============================================================================

const FIELDS = InstanceSettingsSchema.shape;

/** The value schema of each one-column preference key: its field's own schema. */
export const PREFERENCE_VALUE_SCHEMAS = {
  tagStyles: FIELDS.tagStyles,
  cheapLLMSettings: FIELDS.cheapLLMSettings,
  themePreference: FIELDS.themePreference,
  dynamicBackgrounds: FIELDS.dynamicBackgrounds,
  defaultTimestampConfig: FIELDS.defaultTimestampConfig,
  memoryCascadePreferences: FIELDS.memoryCascadePreferences,
  autonomousRoomSettings: FIELDS.autonomousRoomSettings,
  tokenDisplaySettings: FIELDS.tokenDisplaySettings,
  contextCompressionSettings: FIELDS.contextCompressionSettings,
  llmLoggingSettings: FIELDS.llmLoggingSettings,
  agentModeSettings: FIELDS.agentModeSettings,
  coreWhisper: FIELDS.coreWhisper,
  thinkingDisplay: FIELDS.thinkingDisplay,
  answerConfirmationSettings: FIELDS.answerConfirmationSettings,
  smartTypographySettings: FIELDS.smartTypographySettings,
  storyBackgroundsSettings: FIELDS.storyBackgroundsSettings,
  wardrobeImageSettings: FIELDS.wardrobeImageSettings,
  conciergeSettings: FIELDS.conciergeSettings,
  autoLockSettings: FIELDS.autoLockSettings,
  timezone: FIELDS.timezone,
  defaultRoleplayTemplateId: FIELDS.defaultRoleplayTemplateId,
  imageDescriptionProfileId: FIELDS.imageDescriptionProfileId,
} satisfies Record<PreferenceValueKey, z.ZodType>;

export { InstanceSettingsSchema };
export type { InstanceSettings };
export type InstanceSettingsField = keyof InstanceSettings;

/**
 * What decides which model a chat's text goes to in work outside a turn: the
 * background model, and whether the Concierge may send it to the uncensored
 * desk. Such work names both in `getInstanceSettings({ require })`: a default
 * in place of a damaged one may send the text to a provider that nobody chose,
 * and the work can be done again once the setting is mended.
 */
export const MODEL_ROUTE_PREFERENCES = ['cheapLLMSettings', 'conciergeSettings'] as const satisfies readonly InstanceSettingsField[];

/** A write to the instance settings: any subset of the flat fields. */
export type InstanceSettingsPatch = Partial<InstanceSettings>;

// ============================================================================
// The registry
// ============================================================================

export type InstanceSettingClass = 'preference' | 'setting' | 'state';

/** What kind of row an id inside a setting names. */
export type InstanceSettingIdKind =
  | 'connectionProfile'
  | 'imageProfile'
  | 'roleplayTemplate'
  | 'tag'
  | 'character';

/** One field of a key's value that names another row. */
export interface InstanceSettingIdField {
  /** Dotted path inside the key's value; `''` is the value itself. */
  readonly path: string;
  readonly kind: InstanceSettingIdKind;
  /** The ids are the keys of the object at `path`, not its values. */
  readonly mapKeys?: true;
}

export interface InstanceSettingKeyEntry {
  readonly class: InstanceSettingClass;
  /**
   * How the value is stored: `json` (a JSON document, the norm) or `text`
   * (the raw string, for the store pointers, timestamps, version and flags
   * written that way before the registry existed).
   */
  readonly encoding: 'json' | 'text';
  readonly schema: z.ZodType;
  /** The value a key reads as before anything is stored. Never mutate: clone. */
  readonly default: unknown;
  readonly idFields?: readonly InstanceSettingIdField[];
}

/**
 * One file a console composer uploaded, as it was stored: the mark that tells
 * it from a file the person put in the same folder (#1055).
 */
const ConsoleUploadEntrySchema = z.object({
  /** The persona's folder at the root of Quilltap General. */
  folder: z.string(),
  /** Its path in Quilltap General when it was stored. */
  path: z.string(),
  /** The hash of the stored bytes. */
  sha256: z.string(),
  /** ISO 8601. */
  uploadedAt: z.string(),
});
export type ConsoleUploadEntry = z.infer<typeof ConsoleUploadEntrySchema>;

/** The console upload ledger, by mount-file link id. */
export const ConsoleUploadsSchema = z.record(z.string(), ConsoleUploadEntrySchema);
export type ConsoleUploads = z.infer<typeof ConsoleUploadsSchema>;

/** The default a schema gives an absent value (its `.default()`, else undefined). */
function schemaDefault(schema: z.ZodType): unknown {
  return schema.parse(undefined);
}

function preference(
  schema: z.ZodType,
  options: { default?: unknown; idFields?: readonly InstanceSettingIdField[] } = {},
): InstanceSettingKeyEntry {
  return {
    class: 'preference',
    encoding: 'json',
    schema,
    default: 'default' in options ? options.default : schemaDefault(schema),
    ...(options.idFields ? { idFields: options.idFields } : {}),
  };
}

function setting(
  schema: z.ZodType,
  defaultValue: unknown,
  idFields?: readonly InstanceSettingIdField[],
): InstanceSettingKeyEntry {
  return { class: 'setting', encoding: 'json', schema, default: defaultValue, ...(idFields ? { idFields } : {}) };
}

function state(encoding: 'json' | 'text', schema: z.ZodType): InstanceSettingKeyEntry {
  return { class: 'state', encoding, schema, default: null };
}

const P = PREFERENCE_VALUE_SCHEMAS;

export const INSTANCE_SETTING_KEYS: Readonly<Record<InstanceSettingKey, InstanceSettingKeyEntry>> = {
  // --- preference: one column each ---
  tagStyles: preference(P.tagStyles, { idFields: [{ path: '', kind: 'tag', mapKeys: true }] }),
  cheapLLMSettings: preference(P.cheapLLMSettings, {
    idFields: [
      { path: 'userDefinedProfileId', kind: 'connectionProfile' },
      { path: 'defaultCheapProfileId', kind: 'connectionProfile' },
      { path: 'outfitSelectionProfileId', kind: 'connectionProfile' },
    ],
  }),
  themePreference: preference(P.themePreference),
  dynamicBackgrounds: preference(P.dynamicBackgrounds),
  defaultTimestampConfig: preference(P.defaultTimestampConfig),
  memoryCascadePreferences: preference(P.memoryCascadePreferences),
  autonomousRoomSettings: preference(P.autonomousRoomSettings),
  tokenDisplaySettings: preference(P.tokenDisplaySettings),
  contextCompressionSettings: preference(P.contextCompressionSettings),
  llmLoggingSettings: preference(P.llmLoggingSettings),
  agentModeSettings: preference(P.agentModeSettings),
  coreWhisper: preference(P.coreWhisper),
  thinkingDisplay: preference(P.thinkingDisplay),
  answerConfirmationSettings: preference(P.answerConfirmationSettings),
  smartTypographySettings: preference(P.smartTypographySettings),
  storyBackgroundsSettings: preference(P.storyBackgroundsSettings, {
    idFields: [{ path: 'defaultImageProfileId', kind: 'imageProfile' }],
  }),
  // The field is optional in its schema; a fresh instance's value is this.
  wardrobeImageSettings: preference(P.wardrobeImageSettings, {
    default: { imageProfileId: null, generateFromTools: false },
    idFields: [{ path: 'imageProfileId', kind: 'imageProfile' }],
  }),
  conciergeSettings: preference(P.conciergeSettings, {
    default: DEFAULT_CONCIERGE_SETTINGS,
    idFields: [
      { path: 'uncensoredTextProfileId', kind: 'connectionProfile' },
      { path: 'uncensoredVisionProfileId', kind: 'connectionProfile' },
      { path: 'imagePromptProfileId', kind: 'connectionProfile' },
      { path: 'uncensoredImageProfileId', kind: 'imageProfile' },
    ],
  }),
  autoLockSettings: preference(P.autoLockSettings),
  timezone: preference(P.timezone, { default: null }),
  defaultRoleplayTemplateId: preference(P.defaultRoleplayTemplateId, {
    default: null,
    idFields: [{ path: '', kind: 'roleplayTemplate' }],
  }),
  imageDescriptionProfileId: preference(P.imageDescriptionProfileId, {
    default: null,
    idFields: [{ path: '', kind: 'connectionProfile' }],
  }),

  // --- preference: groups of columns ---
  display: preference(DisplaySettingsSchema, { default: DisplaySettingsSchema.parse({}) }),
  composer: preference(ComposerSettingsSchema, { default: ComposerSettingsSchema.parse({}) }),
  pascal: preference(PascalSettingsSchema, { default: PascalSettingsSchema.parse({}) }),

  // --- setting ---
  memoryExtractionLimits: setting(MemoryExtractionLimitsSchema, MemoryExtractionLimitsSchema.parse({})),
  memoryRecall: setting(MemoryRecallSettingsSchema, MemoryRecallSettingsSchema.parse({})),
  memoryConsolidation: setting(MemoryConsolidationSettingsSchema, MemoryConsolidationSettingsSchema.parse({}), [
    { path: 'connectionProfileId', kind: 'connectionProfile' },
  ]),
  memoryExtractionMode: setting(MemoryExtractionModeSettingsSchema, MemoryExtractionModeSettingsSchema.parse({})),
  memoryMaintenance: setting(MemoryMaintenanceSettingsSchema, MemoryMaintenanceSettingsSchema.parse({}), [
    { path: 'perCharacterCapOverrides', kind: 'character', mapKeys: true },
  ]),
  dataRetention: setting(DataRetentionSettingsSchema, { staleChatDays: 30 }),
  brahmaConsole: setting(BrahmaConsoleSettingsSchema, { maxAgentTurns: DEFAULT_BRAHMA_MAX_AGENT_TURNS }, [
    { path: 'inlineConnectionProfileId', kind: 'connectionProfile' },
  ]),
  calliope: setting(CalliopeSettingsSchema, { maxAgentTurns: DEFAULT_CALLIOPE_MAX_AGENT_TURNS }, [
    { path: 'connectionProfileId', kind: 'connectionProfile' },
  ]),
  history: setting(HistorySettingsSchema, HistorySettingsSchema.parse({}), [
    { path: 'profileId', kind: 'connectionProfile' },
  ]),
  taboo: setting(TabooSettingsSchema, { phrases: [] }),
  characterGeneration: setting(CharacterGenerationSettingsSchema, CharacterGenerationSettingsSchema.parse({})),
  chatParallelCalls: setting(ChatParallelCallsSettingsSchema, ChatParallelCallsSettingsSchema.parse({})),
  webSearch: setting(WebSearchSettingsSchema, { providerName: null }),
  maxConcurrentJobs: setting(z.number().int().min(1).max(32), 4),
  characterLog: setting(CharacterLogSettingsSchema, CharacterLogSettingsSchema.parse({})),

  // --- state ---
  lanternBackgroundsMountPointId: state('text', z.string()),
  userUploadsMountPointId: state('text', z.string()),
  generalMountPointId: state('text', z.string()),
  lastMaintenanceSweepAt: state('text', z.string()),
  highest_app_version: state('text', z.string()),
  builtInRoleplayTemplateRekeys: state('json', z.record(z.string(), z.string())),
  headshoulders_backfill_enqueued_v1: state('text', z.string()),
  shared_wardrobe_moved_to_general_v1: state('text', z.string()),
  wardrobe_folder_migrated_v1: state('text', z.string()),
  commonplace_mirrors_rewritten_v2: state('text', z.string()),
  // The vault files a changed memory digest left out of date, as pairs of the
  // holder's and the subject's character id (`lib/memory/commonplace-owed.ts`).
  commonplace_files_owed_v1: state('json', z.array(z.tuple([z.string(), z.string()]))),
  // What could not be taken out of a store yet: a copy of a chat's summary, the id
  // of a deleted tag or project (`lib/file-storage/removals-owed.ts`). The tuple is
  // the first form of a summary's entry: chat, store and link id.
  summary_removals_owed_v1: state('json', z.array(z.union([
    z.tuple([z.string(), z.string(), z.string().nullable()]),
    z.object({ kind: z.literal('summary'), id: z.string(), mountPointId: z.string(), linkId: z.string().nullable(), gone: z.boolean().optional() }),
    z.object({ kind: z.enum(['tag', 'project']), id: z.string(), mountPointId: z.string() }),
  ]))),
  // The document stores an import is filling, to be swapped into the ones it
  // overwrites (`lib/mount-index/store-builds.ts`).
  store_builds_v1: state('json', z.array(z.string())),
  // When the restore began that has not ended yet, or that ended without the
  // characters' vaults (`lib/instance-settings/unfinished-restore.ts`).
  restore_unfinished_v1: state('text', z.string()),
  woken_memories_repaired_v1: state('text', z.string()),
  // Refactor 4.17 Phase 4: 'done' once `settleLegacyFileReferences` has made
  // a full pass with nothing left to file or rewrite (lib/startup/).
  fileReferenceRetarget: state('json', z.literal('done')),
  // 4.20 (#721): 'done' once `settleLegacyFileReferences` has filed the rows
  // whose bytes a 4.4 sweep archived (or found none). From then on a finished
  // step is not reopened for them, and `drop-files-table-v1` no longer waits.
  fileReferenceSweepArchive: state('json', z.literal('done')),
  // A random id minted at first read (#663). The browser scopes its saved
  // workspace layout by it, so instances sharing an origin keep their own tabs.
  workspaceScopeId: state('text', z.string()),
  // The console uploads the daily maintenance has not settled yet (#1055).
  consoleUploads: state('json', ConsoleUploadsSchema),
};

/** The class of any stored key; one the registry does not name is `state`. */
export function classOfInstanceSettingKey(key: string): InstanceSettingClass {
  return Object.prototype.hasOwnProperty.call(INSTANCE_SETTING_KEYS, key)
    ? INSTANCE_SETTING_KEYS[key as InstanceSettingKey].class
    : 'state';
}

/** The fields of each group key, in schema order. */
export const PREFERENCE_GROUP_FIELDS: Readonly<Record<PreferenceGroupKey, readonly InstanceSettingsField[]>> = {
  display: Object.keys(DisplaySettingsSchema.shape) as InstanceSettingsField[],
  composer: Object.keys(ComposerSettingsSchema.shape) as InstanceSettingsField[],
  pascal: Object.keys(PascalSettingsSchema.shape) as InstanceSettingsField[],
};

/** Which preference key holds each flat field. */
export const PREFERENCE_KEY_OF_FIELD: Readonly<Record<InstanceSettingsField, PreferenceKey>> = (() => {
  const map: Partial<Record<InstanceSettingsField, PreferenceKey>> = {};
  for (const key of PREFERENCE_VALUE_KEYS) map[key] = key;
  for (const group of PREFERENCE_GROUP_KEYS) {
    for (const field of PREFERENCE_GROUP_FIELDS[group]) map[field] = group;
  }
  return map as Record<InstanceSettingsField, PreferenceKey>;
})();

/** A deep copy of a JSON-shaped default, so no caller can change the registry's. */
function cloneDefault<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * A fresh instance's settings: every preference key's default, flattened.
 * A new copy on every call, so a caller may change it.
 */
export function defaultInstanceSettings(): InstanceSettings {
  const flat: Record<string, unknown> = {};
  for (const key of PREFERENCE_VALUE_KEYS) {
    flat[key] = cloneDefault(INSTANCE_SETTING_KEYS[key].default);
  }
  for (const group of PREFERENCE_GROUP_KEYS) {
    Object.assign(flat, cloneDefault(INSTANCE_SETTING_KEYS[group].default));
  }
  return flat as InstanceSettings;
}
