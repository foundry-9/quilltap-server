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
 *    version tripwire, one-shot upgrade markers). Never exported. Each says
 *    whose fact it is ({@link StateFact}), and a restore and a wipe act on
 *    that alone (`state-facts.ts`). A key that is not in the registry is
 *    treated as `state`, and as a fact of the database.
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
  'headshoulders_owed_v1',
  'shared_wardrobe_moved_to_general_v1',
  'wardrobe_folder_migrated_v1',
  'wardrobe_folder_projected_characters_v1',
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

/**
 * Whose fact a `state` key is, and why. `applyStateFacts` (`state-facts.ts`)
 * acts on it.
 *
 *  - `database`: true of this database file. Never written from an archive. A
 *    wipe keeps it.
 *  - `data`: true of the content. A replace restore writes the archive's value,
 *    and deletes the key when the archive has none. A wipe deletes it. `merge`
 *    is what Import as New Data does:
 *     - `follow`: the pointer moves to the restored store, when that store was
 *       really written. Otherwise the instance's own stays.
 *     - `keep`: the instance's own value stays.
 *     - `reopen`: the key is deleted unless the archive carries it as done, so
 *       that the pass runs again over what arrived.
 *    `whenNone` is for a marker that must not be missing: what the key says,
 *    instead of being deleted, once the data is gone and no archive has a value.
 */
export type StateFact =
  | { readonly owner: 'database'; readonly why: string }
  | { readonly owner: 'data'; readonly merge: 'follow' | 'keep' | 'reopen'; readonly why: string; readonly whenNone?: string };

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

/** A `state` key's entry: the compiler asks each of them whose fact it is. */
export interface StateKeyEntry extends InstanceSettingKeyEntry {
  readonly class: 'state';
  readonly fact: StateFact;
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

function state(encoding: 'json' | 'text', schema: z.ZodType, fact: StateFact): StateKeyEntry {
  return { class: 'state', encoding, schema, default: null, fact };
}

const ofDatabase = (why: string): StateFact => ({ owner: 'database', why });
const ofData = (merge: Extract<StateFact, { owner: 'data' }>['merge'], why: string): Extract<StateFact, { owner: 'data' }> => ({ owner: 'data', merge, why });

const STORE_THAT_ARRIVES = 'it names a store, and the stores arrive with the data';
const FILED_ONCE = 'it speaks of the files that came with the data; reopened beside the instance\'s own, the pass would bring back one the person deleted';
const RETIRED_WARDROBE_ROWS = 'it speaks of this database\'s rows of the retired wardrobe_items table, which no archive replaces';

const P = PREFERENCE_VALUE_SCHEMAS;

export const INSTANCE_SETTING_KEYS: Readonly<
  Record<PreferenceKey | SettingKey, InstanceSettingKeyEntry> & Record<StateKey, StateKeyEntry>
> = {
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
  lanternBackgroundsMountPointId: state('text', z.string(), ofData('follow', STORE_THAT_ARRIVES)),
  userUploadsMountPointId: state('text', z.string(), ofData('follow', STORE_THAT_ARRIVES)),
  generalMountPointId: state('text', z.string(), ofData('follow', STORE_THAT_ARRIVES)),
  lastMaintenanceSweepAt: state('text', z.string(), ofDatabase('when this server last swept')),
  highest_app_version: state('text', z.string(), ofDatabase('the schema on disk does not change in a restore')),
  builtInRoleplayTemplateRekeys: state('json', z.record(z.string(), z.string()), ofData('keep', 'work that is owed to the projects it came with')),
  // "true" once the pass has looked at every character. Never missing after that:
  // the next start would queue a model call for characters it has no business with.
  headshoulders_backfill_enqueued_v1: state('text', z.string(), {
    ...ofData('keep', 'the characters that arrive are owed the pass by name, in headshoulders_owed_v1, and the ones who were here are not'),
    whenNone: 'true',
  }),
  // The ids of the characters that a restore brought and that the pass has still
  // to look at (`lib/characters/headshoulders-owed.ts`).
  headshoulders_owed_v1: state('json', z.array(z.string()), ofData('keep', 'it names characters by id, and the restore adds the ones that arrive under their ids here')),
  shared_wardrobe_moved_to_general_v1: state('text', z.string(), ofDatabase(RETIRED_WARDROBE_ROWS)),
  wardrobe_folder_migrated_v1: state('text', z.string(), ofDatabase(RETIRED_WARDROBE_ROWS)),
  // JSON array of the characters whose rows the projection put in their vault.
  wardrobe_folder_projected_characters_v1: state('json', z.array(z.string()), ofDatabase(RETIRED_WARDROBE_ROWS)),
  commonplace_mirrors_rewritten_v2: state('text', z.string(), ofData('reopen', 'the pass must see the vaults that arrive')),
  // The vault files a changed memory digest left out of date, as pairs of the
  // holder's and the subject's character id (`lib/memory/commonplace-owed.ts`).
  commonplace_files_owed_v1: state('json', z.array(z.tuple([z.string(), z.string()])), ofData(
    'keep',
    'it names characters by id; beside what is here the archive\'s ids are not used, and the pass that is due again writes their files',
  )),
  // What could not be taken out of a store yet: a copy of a chat's summary, the id
  // of a deleted tag or project (`lib/file-storage/removals-owed.ts`). The tuple is
  // the first form of a summary's entry: chat, store and link id.
  summary_removals_owed_v1: state('json', z.array(z.union([
    z.tuple([z.string(), z.string(), z.string().nullable()]),
    z.object({ kind: z.literal('summary'), id: z.string(), mountPointId: z.string(), linkId: z.string().nullable(), gone: z.boolean().optional() }),
    z.object({ kind: z.enum(['tag', 'project']), id: z.string(), mountPointId: z.string() }),
  ])), ofData('keep', 'it names stores and files by id, and beside what is here the archive\'s ids are not used')),
  // The document stores an import is filling, to be swapped into the ones it
  // overwrites (`lib/mount-index/store-builds.ts`).
  store_builds_v1: state('json', z.array(z.string()), ofData('keep', 'it names half-made stores by id, and beside what is here the archive\'s ids are not used')),
  // When the restore began that has not ended yet, or that ended without the
  // characters' vaults (`lib/instance-settings/unfinished-restore.ts`).
  restore_unfinished_v1: state('text', z.string(), ofDatabase('a restore that is under way here, or was cut short here; only the wipe and the restore set and clear it')),
  woken_memories_repaired_v1: state('text', z.string(), ofData('keep', 'a replace brings the archive bundles to repair from; beside what is here the rows get ids that no bundle knows')),
  // Refactor 4.17 Phase 4: 'done' once `settleLegacyFileReferences` has made
  // a full pass with nothing left to file or rewrite (lib/startup/).
  fileReferenceRetarget: state('json', z.literal('done'), ofData('keep', FILED_ONCE)),
  // 4.20 (#721): 'done' once `settleLegacyFileReferences` has filed the rows
  // whose bytes a 4.4 sweep archived (or found none). From then on a finished
  // step is not reopened for them, and `drop-files-table-v1` no longer waits.
  fileReferenceSweepArchive: state('json', z.literal('done'), ofData('keep', FILED_ONCE)),
  // A random id minted at first read (#663). The browser scopes its saved
  // workspace layout by it, so instances sharing an origin keep their own tabs.
  workspaceScopeId: state('text', z.string(), ofDatabase('it tells two instances apart')),
  // The console uploads the daily maintenance has not settled yet (#1055).
  consoleUploads: state('json', ConsoleUploadsSchema, ofData('keep', 'it is keyed by link id, and beside what is here the archive\'s ids are not used')),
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
