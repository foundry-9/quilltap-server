/**
 * Instance Settings — Application-Wide Key/Value Store
 *
 * The `instance_settings` table is a tiny key/value store for configuration
 * that belongs to the *server instance* rather than to any particular user.
 * Every key is declared in the registry (`./keys.ts`) with its schema, its
 * default and its class.
 *
 * **Instance-wide preferences have one reader and one writer:**
 * {@link getInstanceSettings} and {@link updateInstanceSettings}, over the 25
 * preference keys (`./preference-rows.ts`). They were the `chat_settings`
 * row until `fold-chat-settings-into-instance-settings-v1` (refactor 4.17
 * spec 6, §5.3); `drop-chat-settings-table-v1` (4.18) dropped the table,
 * and nothing may name it again (`settings-store-chokepoint.test.ts`). The typed getters and setters below
 * serve the other keys.
 *
 * Why instance-wide rather than per-user: Quilltap is single-user per
 * instance, and a per-user row accumulated orphans over a database's lifetime
 * (old test users, migrated accounts), so reading a knob meant picking the
 * right row out of the pile. A key names one value for the instance.
 */

import { randomUUID } from 'crypto';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';
import { rawQuery } from '@/lib/database/manager';
import { sqlInList } from '@/lib/database/backends/sqlite/in-list';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import { patchSchemaOf } from '@/lib/schemas/patch-schema';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import {
  ConsoleUploadsSchema,
  INSTANCE_SETTING_KEYS,
  InstanceSettingsSchema,
  PREFERENCE_GROUP_KEYS,
  PREFERENCE_KEYS,
  PREFERENCE_VALUE_KEYS,
  classOfInstanceSettingKey,
  defaultInstanceSettings,
  type ConsoleUploadEntry,
  type ConsoleUploads,
  type InstanceSettingKey,
  type InstanceSettings,
  type InstanceSettingsField,
  type InstanceSettingsPatch,
  type PreferenceGroupKey,
} from './keys';
import {
  assembleInstanceSettings,
  encodePreferenceValue,
  isPreferenceDamaged,
  preferenceValuesOfPatch,
  readGroupFields,
  type StoredSettingRow,
} from './preference-rows';
import { isPortableInstanceSettingKey } from './portable';
import { publishSettingsChanged } from './realtime';
import { salvageSetting } from './salvage';
import {
  BrahmaConsoleSettingsSchema,
  type BrahmaConsoleSettings,
  CalliopeSettingsSchema,
  type CalliopeSettings,
  HistorySettingsSchema,
  type HistorySettings,
  CharacterGenerationSettingsSchema,
  type CharacterGenerationSettings,
  CharacterLogSettingsSchema,
  type CharacterLogSettings,
  ChatParallelCallsSettingsSchema,
  type ChatParallelCallsSettings,
  DataRetentionSettingsSchema,
  type DataRetentionSettings,
  MemoryConsolidationSettingsSchema,
  type MemoryConsolidationSettings,
  MemoryExtractionLimitsSchema,
  type MemoryExtractionLimits,
  MemoryExtractionModeSettingsSchema,
  type MemoryExtractionModeSettings,
  MemoryRecallSettingsSchema,
  type MemoryRecallSettings,
  MemoryMaintenanceSettingsSchema,
  type MemoryMaintenanceSettings,
  TabooSettingsSchema,
  type TabooSettings,
  WebSearchSettingsSchema,
  type WebSearchSettings,
} from '@/lib/schemas/settings.types';
import { isJobChild } from '@/lib/process/runtime';

const KEY_MAX_CONCURRENT_JOBS = 'maxConcurrentJobs';
const KEY_MEMORY_EXTRACTION_LIMITS = 'memoryExtractionLimits';
const KEY_MEMORY_RECALL = 'memoryRecall';
const KEY_MEMORY_CONSOLIDATION = 'memoryConsolidation';
const KEY_MEMORY_EXTRACTION_MODE = 'memoryExtractionMode';
const KEY_MEMORY_MAINTENANCE = 'memoryMaintenance';
const KEY_LANTERN_BACKGROUNDS_MOUNT_POINT_ID = 'lanternBackgroundsMountPointId';
const KEY_USER_UPLOADS_MOUNT_POINT_ID = 'userUploadsMountPointId';
const KEY_GENERAL_MOUNT_POINT_ID = 'generalMountPointId';
const KEY_LAST_MAINTENANCE_SWEEP_AT = 'lastMaintenanceSweepAt';
const KEY_DATA_RETENTION = 'dataRetention';
const KEY_BRAHMA_CONSOLE = 'brahmaConsole';
const KEY_CALLIOPE = 'calliope';
const KEY_HISTORY = 'history';
const KEY_TABOO = 'taboo';
const KEY_CHARACTER_GENERATION = 'characterGeneration';
const KEY_CHAT_PARALLEL_CALLS = 'chatParallelCalls';
const KEY_WEB_SEARCH = 'webSearch';
const KEY_CHARACTER_LOG = 'characterLog';
const KEY_FILE_REFERENCE_RETARGET = 'fileReferenceRetarget';
const KEY_FILE_REFERENCE_SWEEP_ARCHIVE = 'fileReferenceSweepArchive';

/** Key the version guard writes (see `lib/startup/version-guard.ts`). */
const KEY_HIGHEST_APP_VERSION = 'highest_app_version';
const KEY_WORKSPACE_SCOPE_ID = 'workspaceScopeId';
const KEY_CONSOLE_UPLOADS = 'consoleUploads';

// Every default is the registry's (`./keys.ts`): one copy each.
const DEFAULTS = INSTANCE_SETTING_KEYS;
const DEFAULT_MAX_CONCURRENT_JOBS = DEFAULTS.maxConcurrentJobs.default as number;
const DEFAULT_MEMORY_EXTRACTION_LIMITS = DEFAULTS.memoryExtractionLimits.default as MemoryExtractionLimits;
const DEFAULT_MEMORY_RECALL_SETTINGS = DEFAULTS.memoryRecall.default as MemoryRecallSettings;
const DEFAULT_MEMORY_MAINTENANCE_SETTINGS = DEFAULTS.memoryMaintenance.default as MemoryMaintenanceSettings;
const DEFAULT_MEMORY_CONSOLIDATION_SETTINGS = DEFAULTS.memoryConsolidation.default as MemoryConsolidationSettings;
const DEFAULT_MEMORY_EXTRACTION_MODE_SETTINGS =
  DEFAULTS.memoryExtractionMode.default as MemoryExtractionModeSettings;
const DEFAULT_DATA_RETENTION_SETTINGS = DEFAULTS.dataRetention.default as DataRetentionSettings;
const DEFAULT_BRAHMA_CONSOLE_SETTINGS = DEFAULTS.brahmaConsole.default as BrahmaConsoleSettings;
const DEFAULT_CALLIOPE_SETTINGS = DEFAULTS.calliope.default as CalliopeSettings;
const DEFAULT_HISTORY_SETTINGS = DEFAULTS.history.default as HistorySettings;
const DEFAULT_CHARACTER_GENERATION_SETTINGS = DEFAULTS.characterGeneration.default as CharacterGenerationSettings;
const DEFAULT_CHAT_PARALLEL_CALLS_SETTINGS = DEFAULTS.chatParallelCalls.default as ChatParallelCallsSettings;
const DEFAULT_WEB_SEARCH_SETTINGS = DEFAULTS.webSearch.default as WebSearchSettings;
const DEFAULT_CHARACTER_LOG_SETTINGS = DEFAULTS.characterLog.default as CharacterLogSettings;
const DEFAULT_TABOO_SETTINGS = DEFAULTS.taboo.default as TabooSettings;

const SELECT_SETTING = 'SELECT "value" FROM "instance_settings" WHERE "key" = ?';
const UPSERT_SETTING =
  'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ' +
  'ON CONFLICT("key") DO UPDATE SET "value" = excluded."value"';

async function readSetting(key: string): Promise<string | null> {
  try {
    const rows = (await rawQuery<Array<{ value: string }>>(
      SELECT_SETTING,
      [key],
    )) ?? [];
    return rows[0]?.value ?? null;
  } catch (error) {
    logger.warn('[InstanceSettings] Failed to read setting', {
      key,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * {@link readSetting} for a caller that decides something on the answer: a read
 * that failed throws, and null means only that the key was never written.
 */
async function readSettingOrThrow(key: string): Promise<string | null> {
  const rows = (await rawQuery<Array<{ value: string }>>(
    SELECT_SETTING,
    [key],
  )) ?? [];
  return rows[0]?.value ?? null;
}

/** Write one key, and tell every open window unless it is a `state` key. */
async function writeSetting(key: string, value: string): Promise<void> {
  await rawQuery(UPSERT_SETTING, [key, value]);
  if (classOfInstanceSettingKey(key) !== 'state') publishSettingsChanged([key]);
}

/**
 * Read a JSON-encoded setting and validate it against `schema`. Returns
 * `defaults` when the row has never been written, and — with a warning —
 * when the stored value fails to parse or validate, so a corrupted row
 * degrades to the documented default rather than taking the caller down.
 */
async function readJsonSetting<T>(
  key: string,
  schema: z.ZodType<T>,
  defaults: T,
): Promise<T> {
  const raw = await readSetting(key);
  if (raw === null) return defaults;
  try {
    return schema.parse(JSON.parse(raw));
  } catch (error) {
    logger.warn(`[InstanceSettings] ${key} failed to parse — using defaults`, {
      error: getErrorMessage(error),
    });
    return defaults;
  }
}

/**
 * {@link readJsonSetting} for a caller that decides something on the answer:
 * `defaults` only when the key was never written. A failed read throws, and so
 * does a stored value that does not parse or validate.
 */
async function readJsonSettingOrThrow<T>(
  key: string,
  schema: z.ZodType<T>,
  defaults: T,
): Promise<T> {
  let raw: string | null;
  try {
    raw = await readSettingOrThrow(key);
  } catch (error) {
    logger.error('[InstanceSettings] Failed to read a setting', { key, error: getErrorMessage(error) });
    throw error;
  }
  logger.debug('[InstanceSettings] Read a setting strictly', { key, stored: raw !== null });
  if (raw === null) return defaults;
  try {
    return schema.parse(JSON.parse(raw));
  } catch (error) {
    logger.error('[InstanceSettings] A required setting is damaged', { key, error: getErrorMessage(error) });
    throw new Error(`The saved setting "${key}" is damaged and cannot be read`);
  }
}

/** The settings that a route built by `createInstanceSettingHandlers` serves to its card. */
interface EditableSettings {
  dataRetention: DataRetentionSettings;
  brahmaConsole: BrahmaConsoleSettings;
  calliope: CalliopeSettings;
  history: HistorySettings;
  taboo: TabooSettings;
  characterGeneration: CharacterGenerationSettings;
  chatParallelCalls: ChatParallelCallsSettings;
  webSearch: WebSearchSettings;
  characterLog: CharacterLogSettings;
}

/** A setting as its card shows it. */
export interface SettingForEdit<T> {
  value: T;
  /** The stored value is one its schema refuses, and `value` is what a save would keep of it. */
  damaged: boolean;
}

/**
 * Read a setting for the card that edits it. A failed read throws, so a card
 * never shows defaults in place of what it could not read. A damaged value
 * comes back repaired as a save repairs it ({@link salvageSetting}), and says
 * so: until it is saved, the code that requires the setting refuses it.
 */
export async function readSettingForEdit<K extends keyof EditableSettings>(
  key: K,
): Promise<SettingForEdit<EditableSettings[K]>> {
  const schema = INSTANCE_SETTING_KEYS[key].schema as z.ZodType<EditableSettings[K]>;
  const defaults = INSTANCE_SETTING_KEYS[key].default as EditableSettings[K];
  const raw = await readSettingOrThrow(key);
  if (raw === null) return { value: structuredClone(defaults), damaged: false };
  let stored: ReturnType<typeof schema.safeParse> | null;
  try {
    stored = schema.safeParse(JSON.parse(raw));
  } catch {
    // Not JSON. The parser's message quotes the text, so it is not logged.
    stored = null;
  }
  logger.debug('[InstanceSettings] Read a setting for its card', { key, damaged: !stored?.success });
  if (stored?.success) return { value: stored.data, damaged: false };
  return { value: salvageSetting(key, schema, defaults, raw), damaged: true };
}

/**
 * Validate `value` against `schema` and write it as JSON on the connection of
 * the transaction it is part of. Returns the validated value: what the row now
 * holds. Only {@link patchJsonSetting} calls it.
 */
function writeJsonSetting<T>(db: DatabaseType, key: string, schema: z.ZodType<T>, value: T): T {
  const validated = schema.parse(value);
  db.prepare(UPSERT_SETTING).run(key, JSON.stringify(validated));
  return validated;
}

/** `current` with the fields of `patch` laid over it. A field that is `undefined` was not sent. */
function withFields<T extends object>(current: T, patch: Partial<T>): T {
  const sent = Object.fromEntries(Object.entries(patch ?? {}).filter(([, value]) => value !== undefined));
  return { ...current, ...sent };
}

/**
 * Change a JSON setting: the one door for a write that depends on what is
 * stored. The strict read, `change`, the validation and the write are one
 * transaction on the settings write chain, so no other save comes between
 * them.
 *
 * - A read that fails throws, and nothing is written.
 * - A key that was never written starts from `defaults`.
 * - A stored value its schema refuses starts from its good fields
 *   ({@link salvageSetting}).
 * - A result its schema refuses is a `ZodError`, and nothing is written.
 * - `change` must be synchronous. Handing back `current` itself means there is
 *   nothing to change, and nothing is written.
 *
 * Returns what the row now holds. Every open window is told, unless the key is
 * a `state` key. Parent only: in the job child it throws
 * {@link InstanceSettingsWriteInChildError}.
 */
async function patchJsonSetting<T extends object>(
  key: InstanceSettingKey,
  schema: z.ZodType<T>,
  defaults: T,
  change: (current: T) => T,
): Promise<T> {
  if (isJobChild()) {
    logger.warn('[InstanceSettings] Refused a settings write in the job child', { fields: [key] });
    throw new InstanceSettingsWriteInChildError([key]);
  }
  const { runAtomicallyOnMainDb } = await loadMainDb();
  const { saved, written } = await settingsWriteChain('instance', async () =>
    runAtomicallyOnMainDb('Instance settings', (db) => {
      const row = db.prepare(SELECT_SETTING).get(key) as { value: string } | undefined;
      const current = row ? salvageSetting(key, schema, defaults, row.value) : structuredClone(defaults);
      const next = change(current);
      if (next === current) return { saved: current, written: false };
      return { saved: writeJsonSetting(db, key, schema, next), written: true };
    }),
  );
  logger.debug('[InstanceSettings] Patched a setting', { key, written });
  if (written && classOfInstanceSettingKey(key) !== 'state') publishSettingsChanged([key]);
  return saved;
}

/**
 * A change to a setting: the fields to set, or a function of the value as it
 * stands when the write runs. The function answers the fields to set, so a
 * whole object made from an earlier read is never what is written.
 */
export type SettingChange<T extends object> = Partial<T> | ((current: T) => Partial<T>);

/** Lay a {@link SettingChange} over a setting through {@link patchJsonSetting}. */
function changeJsonSetting<T extends object>(
  key: InstanceSettingKey,
  schema: z.ZodType<T>,
  defaults: T,
  change: SettingChange<T>,
): Promise<T> {
  return patchJsonSetting(key, schema, defaults, (current) =>
    withFields(current, typeof change === 'function' ? change(current) : change),
  );
}

/**
 * Read the per-instance global background-job concurrency cap — the maximum
 * number of jobs of any type the dispatcher runs at once. Returns the
 * documented default (4) when the setting hasn't been written yet; clamped to
 * the supported 1–32 range. The dispatcher re-reads this each claim cycle, so a
 * change takes effect within ~2 s without a restart.
 */
export async function getMaxConcurrentJobs(): Promise<number> {
  const raw = await readSetting(KEY_MAX_CONCURRENT_JOBS);
  if (raw === null) return DEFAULT_MAX_CONCURRENT_JOBS;
  const parsed = Math.floor(Number(raw));
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_MAX_CONCURRENT_JOBS;
  return Math.max(1, Math.min(32, parsed));
}

export async function setMaxConcurrentJobs(value: number): Promise<void> {
  if (!Number.isFinite(value)) {
    throw new Error('Concurrency must be a finite number');
  }
  const clamped = Math.max(1, Math.min(32, Math.floor(value)));
  await writeSetting(KEY_MAX_CONCURRENT_JOBS, String(clamped));
}

/**
 * Read the per-instance memory extraction rate limits. Returns the
 * documented defaults (off, 20/hour, soft-start 0.7, soft-floor 0.7)
 * when the setting hasn't been written yet.
 */
export async function getMemoryExtractionLimits(): Promise<MemoryExtractionLimits> {
  return readJsonSetting(
    KEY_MEMORY_EXTRACTION_LIMITS,
    MemoryExtractionLimitsSchema,
    DEFAULT_MEMORY_EXTRACTION_LIMITS,
  );
}

export async function setMemoryExtractionLimits(
  change: SettingChange<MemoryExtractionLimits>,
): Promise<MemoryExtractionLimits> {
  return changeJsonSetting(
    KEY_MEMORY_EXTRACTION_LIMITS,
    MemoryExtractionLimitsSchema,
    DEFAULT_MEMORY_EXTRACTION_LIMITS,
    change,
  );
}

/**
 * Read the per-instance Commonplace Book recall settings (cross-project scope
 * policy). Returns the documented default (`down-weight`) when the setting
 * hasn't been written yet. Read on the per-turn recall path
 * (`lib/chat/context-manager.ts`, `lib/services/chat-message/pre-compute.service.ts`).
 */
export async function getMemoryRecallSettings(): Promise<MemoryRecallSettings> {
  return readJsonSetting(KEY_MEMORY_RECALL, MemoryRecallSettingsSchema, DEFAULT_MEMORY_RECALL_SETTINGS);
}

export async function setMemoryRecallSettings(
  change: SettingChange<MemoryRecallSettings>,
): Promise<MemoryRecallSettings> {
  return changeJsonSetting(KEY_MEMORY_RECALL, MemoryRecallSettingsSchema, DEFAULT_MEMORY_RECALL_SETTINGS, change);
}

/**
 * Read the consolidation job's settings (`instance_settings['memoryConsolidation']`).
 * Partial stored values are filled from the schema defaults.
 */
export async function getMemoryConsolidationSettings(): Promise<MemoryConsolidationSettings> {
  return readJsonSetting(
    KEY_MEMORY_CONSOLIDATION,
    MemoryConsolidationSettingsSchema,
    DEFAULT_MEMORY_CONSOLIDATION_SETTINGS,
  );
}

export async function setMemoryConsolidationSettings(
  change: SettingChange<MemoryConsolidationSettings>,
): Promise<MemoryConsolidationSettings> {
  return changeJsonSetting(
    KEY_MEMORY_CONSOLIDATION,
    MemoryConsolidationSettingsSchema,
    DEFAULT_MEMORY_CONSOLIDATION_SETTINGS,
    change,
  );
}

/**
 * Read the OTHER-pass grain setting (`instance_settings['memoryExtractionMode']`).
 * Defaults to 'hybrid'.
 */
export async function getMemoryExtractionModeSettings(): Promise<MemoryExtractionModeSettings> {
  return readJsonSetting(
    KEY_MEMORY_EXTRACTION_MODE,
    MemoryExtractionModeSettingsSchema,
    DEFAULT_MEMORY_EXTRACTION_MODE_SETTINGS,
  );
}

export async function setMemoryExtractionModeSettings(
  change: SettingChange<MemoryExtractionModeSettings>,
): Promise<MemoryExtractionModeSettings> {
  return changeJsonSetting(
    KEY_MEMORY_EXTRACTION_MODE,
    MemoryExtractionModeSettingsSchema,
    DEFAULT_MEMORY_EXTRACTION_MODE_SETTINGS,
    change,
  );
}

/**
 * Read the memory maintenance settings (`instance_settings['memoryMaintenance']`:
 * enabled, the per-character cap and its overrides). Moved here from
 * `chat_settings.autoHousekeepingSettings` by `move-memory-maintenance-settings-v1`.
 * Read through `resolveMemorySettings` (`lib/memory/settings.ts`), whose
 * `capFor` is the one cap resolver.
 */
export async function getMemoryMaintenanceSettings(): Promise<MemoryMaintenanceSettings> {
  return readJsonSetting(
    KEY_MEMORY_MAINTENANCE,
    MemoryMaintenanceSettingsSchema,
    DEFAULT_MEMORY_MAINTENANCE_SETTINGS,
  );
}

export async function setMemoryMaintenanceSettings(
  change: SettingChange<MemoryMaintenanceSettings>,
): Promise<MemoryMaintenanceSettings> {
  return changeJsonSetting(
    KEY_MEMORY_MAINTENANCE,
    MemoryMaintenanceSettingsSchema,
    DEFAULT_MEMORY_MAINTENANCE_SETTINGS,
    change,
  );
}

/**
 * Read the per-instance data-retention settings (the stale-chat window that
 * governs the daily maintenance sweep's cache collapse and image collapse).
 * Returns the documented default (30 days) when the setting hasn't been
 * written yet, and when it cannot be read: a sweep reads it with
 * {@link getDataRetentionSettingsOrThrow}.
 */
export async function getDataRetentionSettings(): Promise<DataRetentionSettings> {
  return readJsonSetting(KEY_DATA_RETENTION, DataRetentionSettingsSchema, DEFAULT_DATA_RETENTION_SETTINGS);
}

/**
 * {@link getDataRetentionSettings} for a caller that deletes by the window: a
 * failed read and a damaged stored value throw. The default is the answer only
 * when nothing was ever saved.
 */
export async function getDataRetentionSettingsOrThrow(): Promise<DataRetentionSettings> {
  return readJsonSettingOrThrow(KEY_DATA_RETENTION, DataRetentionSettingsSchema, DEFAULT_DATA_RETENTION_SETTINGS);
}

/** Persist the data-retention settings; returns exactly what was stored. */
export async function setDataRetentionSettings(
  change: SettingChange<DataRetentionSettings>,
): Promise<DataRetentionSettings> {
  return changeJsonSetting(KEY_DATA_RETENTION, DataRetentionSettingsSchema, DEFAULT_DATA_RETENTION_SETTINGS, change);
}

/**
 * Read the characters' Log retention (`instance_settings['characterLog']`):
 * how many days a Log line is kept, 0 = every line. Returns the default
 * (keep every line) when the setting hasn't been written yet. Read by the
 * daily cleanup scheduler (`runScheduledCleanup`), and by the cleanup job
 * (`LLM_LOG_CLEANUP`). A failed read or a damaged value also answers the
 * default, which deletes nothing.
 */
export async function getCharacterLogSettings(): Promise<CharacterLogSettings> {
  const settings = await readJsonSetting(
    KEY_CHARACTER_LOG,
    CharacterLogSettingsSchema,
    DEFAULT_CHARACTER_LOG_SETTINGS,
  );
  logger.debug('[InstanceSettings] Read character log settings', {
    retentionDays: settings.retentionDays,
  });
  return settings;
}

/** Persist the characters' Log retention; returns exactly what was stored. */
export async function setCharacterLogSettings(
  change: SettingChange<CharacterLogSettings>,
): Promise<CharacterLogSettings> {
  const validated = await changeJsonSetting(
    KEY_CHARACTER_LOG,
    CharacterLogSettingsSchema,
    DEFAULT_CHARACTER_LOG_SETTINGS,
    change,
  );
  logger.debug('[InstanceSettings] Wrote character log settings', {
    retentionDays: validated.retentionDays,
  });
  return validated;
}

/**
 * Read the character generators' settings: how many model calls the AI
 * Wizard, Refine from Memories and Instructions and Summon From Lore make at
 * once. Returns the
 * documented default (4) when the setting hasn't been written yet. Read once
 * at the start of each run.
 */
export async function getCharacterGenerationSettings(): Promise<CharacterGenerationSettings> {
  return readJsonSetting(
    KEY_CHARACTER_GENERATION,
    CharacterGenerationSettingsSchema,
    DEFAULT_CHARACTER_GENERATION_SETTINGS,
  );
}

/** Persist the character generators' settings; returns exactly what was stored. */
export async function setCharacterGenerationSettings(
  change: SettingChange<CharacterGenerationSettings>,
): Promise<CharacterGenerationSettings> {
  return changeJsonSetting(
    KEY_CHARACTER_GENERATION,
    CharacterGenerationSettingsSchema,
    DEFAULT_CHARACTER_GENERATION_SETTINGS,
    change,
  );
}

/**
 * Read the chat parallel-call settings: how many calls a chat makes at once
 * where they do not read one another's answers (a response's read-only tool
 * calls, memory extraction's model calls, the work after a summary fold).
 * Returns the documented default (4) when the setting hasn't been written yet.
 * Read once per unit of work — a tool batch, an extraction, a fold.
 */
export async function getChatParallelCallsSettings(): Promise<ChatParallelCallsSettings> {
  return readJsonSetting(
    KEY_CHAT_PARALLEL_CALLS,
    ChatParallelCallsSettingsSchema,
    DEFAULT_CHAT_PARALLEL_CALLS_SETTINGS,
  );
}

/** Persist the chat parallel-call settings; returns exactly what was stored. */
export async function setChatParallelCallsSettings(
  change: SettingChange<ChatParallelCallsSettings>,
): Promise<ChatParallelCallsSettings> {
  return changeJsonSetting(
    KEY_CHAT_PARALLEL_CALLS,
    ChatParallelCallsSettingsSchema,
    DEFAULT_CHAT_PARALLEL_CALLS_SETTINGS,
    change,
  );
}

/**
 * Read the instance-wide web search settings: which search provider the
 * `search_web` tool runs on when neither the chat nor its project names one.
 * `providerName: null` (the default) is automatic. Read by
 * `resolveSearchProvider` only.
 */
export async function getWebSearchSettings(): Promise<WebSearchSettings> {
  return readJsonSetting(KEY_WEB_SEARCH, WebSearchSettingsSchema, DEFAULT_WEB_SEARCH_SETTINGS);
}

/** Persist the web search settings; returns exactly what was stored. */
export async function setWebSearchSettings(change: SettingChange<WebSearchSettings>): Promise<WebSearchSettings> {
  return changeJsonSetting(KEY_WEB_SEARCH, WebSearchSettingsSchema, DEFAULT_WEB_SEARCH_SETTINGS, change);
}

/**
 * Read the per-instance Brahma Console settings (the agent-turn budget that
 * caps how many tool-use rounds a Console query may take before it is forced to
 * answer). Returns the documented default (10 turns) when the setting hasn't
 * been written yet. The duplicate/stale-query guard is independent of this
 * value and still short-circuits a stuck loop regardless.
 */
export async function getBrahmaConsoleSettings(): Promise<BrahmaConsoleSettings> {
  return readJsonSetting(KEY_BRAHMA_CONSOLE, BrahmaConsoleSettingsSchema, DEFAULT_BRAHMA_CONSOLE_SETTINGS);
}

/** The running history's settings: drafting profile, standing-facts cap, Recent History size. */
export async function getHistorySettings(): Promise<HistorySettings> {
  return readJsonSetting(KEY_HISTORY, HistorySettingsSchema, DEFAULT_HISTORY_SETTINGS);
}

/** Persist the running history's settings; returns exactly what was stored. */
export async function setHistorySettings(change: SettingChange<HistorySettings>): Promise<HistorySettings> {
  return changeJsonSetting(KEY_HISTORY, HistorySettingsSchema, DEFAULT_HISTORY_SETTINGS, change);
}

/** Calliope's settings: her default engine and her turn budget (defaults when unwritten). */
export async function getCalliopeSettings(): Promise<CalliopeSettings> {
  return readJsonSetting(KEY_CALLIOPE, CalliopeSettingsSchema, DEFAULT_CALLIOPE_SETTINGS);
}

/** Persist Calliope's settings; returns exactly what was stored. */
export async function setCalliopeSettings(change: SettingChange<CalliopeSettings>): Promise<CalliopeSettings> {
  return changeJsonSetting(KEY_CALLIOPE, CalliopeSettingsSchema, DEFAULT_CALLIOPE_SETTINGS, change);
}

/** Persist the Brahma Console settings; returns exactly what was stored. */
export async function setBrahmaConsoleSettings(
  change: SettingChange<BrahmaConsoleSettings>,
): Promise<BrahmaConsoleSettings> {
  return changeJsonSetting(KEY_BRAHMA_CONSOLE, BrahmaConsoleSettingsSchema, DEFAULT_BRAHMA_CONSOLE_SETTINGS, change);
}

/**
 * Normalize a raw phrase list the way {@link setTabooSettings} stores it: trim
 * each entry, drop the ones that trimmed away to nothing, and drop
 * case-insensitive duplicates keeping the FIRST occurrence.
 *
 * Order is deliberately preserved rather than sorted. The rendered section sits
 * inside the cacheable system-prompt prefix, so the byte order matters; leaving
 * it under the user's control means it only shifts when they actually edit the
 * list (a legitimate cache invalidation) instead of every time a phrase is
 * added in the "wrong" alphabetical spot.
 */
export function normalizeTabooPhrases(phrases: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of phrases) {
    const phrase = typeof raw === 'string' ? raw.trim() : '';
    if (!phrase) continue;
    const fingerprint = phrase.toLowerCase();
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    out.push(phrase);
  }
  return out;
}

/**
 * Read the per-instance Taboo list — the phrases no character may utter.
 * Returns an empty list when the setting has never been written, which is what
 * suppresses the prompt section entirely (see `renderTabooSection`). Read once
 * per turn on the conversational path (`lib/chat/context-manager.ts`).
 */
export async function getTabooSettings(): Promise<TabooSettings> {
  const settings = await readJsonSetting(KEY_TABOO, TabooSettingsSchema, DEFAULT_TABOO_SETTINGS);
  logger.debug('[InstanceSettings] Read taboo settings', {
    phraseCount: settings.phrases.length,
  });
  return settings;
}

/**
 * Persist the per-instance Taboo list, normalized (see
 * {@link normalizeTabooPhrases}). Returns exactly what was stored so callers —
 * the PUT route, and through it the settings UI — echo the normalized list
 * rather than the raw one they submitted.
 */
export async function setTabooSettings(change: SettingChange<TabooSettings>): Promise<TabooSettings> {
  const validated = await patchJsonSetting(KEY_TABOO, TabooSettingsSchema, DEFAULT_TABOO_SETTINGS, (current) => {
    const merged = withFields(current, typeof change === 'function' ? change(current) : change);
    return { ...merged, phrases: normalizeTabooPhrases(merged.phrases) };
  });
  logger.debug('[InstanceSettings] Wrote taboo settings', {
    phraseCount: validated.phrases.length,
  });
  return validated;
}

/**
 * Read the Lantern Backgrounds mount-point id. The provisioning migration
 * writes this on first boot; runtime callers (the Lantern bridge) read it
 * to find where to land generated story backgrounds when no project context
 * is available.
 */
export async function getLanternBackgroundsMountPointId(): Promise<string | null> {
  return readSetting(KEY_LANTERN_BACKGROUNDS_MOUNT_POINT_ID);
}


/**
 * Read the Quilltap Uploads mount-point id. The provisioning migration writes
 * this on first boot; runtime callers (the user-uploads bridge) read it to
 * find where to land project-less file uploads, image pastes, shell-tool
 * copies, capabilities reports, and restored project-less backup files.
 */
export async function getUserUploadsMountPointId(): Promise<string | null> {
  return readSetting(KEY_USER_UPLOADS_MOUNT_POINT_ID);
}


/**
 * Read the Quilltap General mount-point id. The provisioning migration writes
 * this on first boot; runtime callers (`lib/scenarios/location.ts`)
 * read it to find the instance-wide store that houses general chat-starter
 * scenarios offered alongside project and character scenarios.
 */
export async function getGeneralMountPointId(): Promise<string | null> {
  return readSetting(KEY_GENERAL_MOUNT_POINT_ID);
}

/** {@link getGeneralMountPointId}, throwing when the setting could not be read. */
export async function getGeneralMountPointIdOrThrow(): Promise<string | null> {
  return readSettingOrThrow(KEY_GENERAL_MOUNT_POINT_ID);
}

/**
 * The instance's own time zone setting, throwing when it could not be read: for
 * a caller that writes dates by it. Null when there is no row. A row that names
 * no zone, or cannot be understood, answers `{ timeZone: null }`: the two differ
 * for a restore, which writes a backup's zone only where there is no row.
 */
export async function getStoredTimeZoneOrThrow(): Promise<{ timeZone: string | null } | null> {
  const value = await readSettingOrThrow('timezone');
  if (value === null) return null;
  return { timeZone: assembleInstanceSettings([{ key: 'timezone', value }]).timezone ?? null };
}

/** The keys that say which stores are Quilltap General, Quilltap Uploads and Lantern Backgrounds. */
export type BuiltInStorePointerKey =
  | typeof KEY_GENERAL_MOUNT_POINT_ID
  | typeof KEY_USER_UPLOADS_MOUNT_POINT_ID
  | typeof KEY_LANTERN_BACKGROUNDS_MOUNT_POINT_ID;

/**
 * The id a built-in store's key holds, or null when it was never written.
 *
 * @throws when the setting could not be read
 */
export async function getBuiltInStoreIdOrThrow(key: BuiltInStorePointerKey): Promise<string | null> {
  return readSettingOrThrow(key);
}

/**
 * Point one of the built-in stores' keys at a store. Only
 * `ensureBuiltInStores` (`lib/mount-index/built-in-stores.ts`) calls it, once
 * the store is there. Parent only: in the job child it throws
 * {@link InstanceSettingsWriteInChildError}.
 */
export async function setBuiltInStorePointer(key: BuiltInStorePointerKey, storeId: string): Promise<void> {
  if (isJobChild()) throw new InstanceSettingsWriteInChildError([key]);
  await writeSetting(key, storeId);
  logger.debug('[InstanceSettings] Pointed a built-in store key at its store', { key, storeId });
}


/**
 * Read the timestamp of the last completed scheduled maintenance pass, as a
 * `Date`, or `null` if it has never run (or the stored value is unparseable).
 * Note this marks when a pass *finished*, not that every sweep within it
 * succeeded: the scheduler records it at the end of the pass even when an
 * individual sweep failed (failures are isolated and swallowed), so a transient
 * error in one sweep doesn't force a full re-run on the next dev restart.
 *
 * The maintenance scheduler (`lib/background-jobs/scheduled-maintenance.ts`)
 * has no job rows to peek at — unlike the memory-housekeeping scheduler, which
 * short-circuits its startup tick via `backgroundJobs.findRecentByType`. So it
 * persists this timestamp here instead and reads it back at boot to decide
 * whether to skip the dev-restart-friendly startup tick. Instance-scoped and
 * internal: not user-facing, not part of any `.qtap`/SillyTavern export.
 */
export async function getLastMaintenanceSweepAt(): Promise<Date | null> {
  const raw = await readSetting(KEY_LAST_MAINTENANCE_SWEEP_AT);
  if (raw === null) return null;
  const ts = new Date(raw);
  return Number.isNaN(ts.getTime()) ? null : ts;
}

/**
 * Record the timestamp of a completed scheduled maintenance pass (ISO 8601).
 * Written at the end of the pass regardless of whether individual sweeps
 * failed — it tracks "last attempted pass," not "last fully-successful pass."
 */
export async function setLastMaintenanceSweepAt(when: Date = new Date()): Promise<void> {
  await writeSetting(KEY_LAST_MAINTENANCE_SWEEP_AT, when.toISOString());
}

/**
 * Whether the boot step `settleLegacyFileReferences` (refactor 4.17 Phase 4)
 * has finished: true once a full pass found nothing left to file or rewrite.
 * A stored value the key's schema refuses reads as not finished, so the step
 * runs again rather than being skipped on a guess.
 */
export async function isFileReferenceRetargetDone(): Promise<boolean> {
  const raw = await readSetting(KEY_FILE_REFERENCE_RETARGET);
  if (raw === null) return false;
  try {
    return INSTANCE_SETTING_KEYS.fileReferenceRetarget.schema.safeParse(JSON.parse(raw)).success;
  } catch {
    logger.warn('[InstanceSettings] fileReferenceRetarget is not valid JSON; treating the step as unfinished');
    return false;
  }
}

/**
 * Record that `settleLegacyFileReferences` has finished (`"done"`), so later
 * boots skip it. Parent only: in the job child it throws
 * {@link InstanceSettingsWriteInChildError}.
 */
export async function markFileReferenceRetargetDone(): Promise<void> {
  if (isJobChild()) {
    throw new InstanceSettingsWriteInChildError([KEY_FILE_REFERENCE_RETARGET]);
  }
  await writeSetting(KEY_FILE_REFERENCE_RETARGET, JSON.stringify('done'));
  logger.debug('[InstanceSettings] Recorded the stored-file reference retarget as done');
}

/**
 * Whether `settleLegacyFileReferences` has filed the retired rows whose bytes
 * a 4.4 sweep archived (#721), or found none to file: the archive pass's own
 * one-time marker. Once it is set, a finished step is not reopened for such a
 * row (so a file the user deletes after it was recovered stays deleted), and
 * `drop-files-table-v1` no longer waits on one. A stored value the key's
 * schema refuses reads as not done.
 */
export async function isFileReferenceSweepArchiveDone(): Promise<boolean> {
  const raw = await readSetting(KEY_FILE_REFERENCE_SWEEP_ARCHIVE);
  if (raw === null) return false;
  try {
    return INSTANCE_SETTING_KEYS.fileReferenceSweepArchive.schema.safeParse(JSON.parse(raw)).success;
  } catch {
    logger.warn('[InstanceSettings] fileReferenceSweepArchive is not valid JSON; treating the archive pass as unfinished');
    return false;
  }
}

/**
 * Record that the archive pass of `settleLegacyFileReferences` has finished
 * (`"done"`). Parent only: in the job child it throws
 * {@link InstanceSettingsWriteInChildError}.
 */
export async function markFileReferenceSweepArchiveDone(): Promise<void> {
  if (isJobChild()) {
    throw new InstanceSettingsWriteInChildError([KEY_FILE_REFERENCE_SWEEP_ARCHIVE]);
  }
  await writeSetting(KEY_FILE_REFERENCE_SWEEP_ARCHIVE, JSON.stringify('done'));
  logger.debug('[InstanceSettings] Recorded the sweep-archive filing as done');
}

/**
 * This instance's workspace scope id (`workspaceScopeId`): a random id the
 * browser keys its saved tab layout by, so two instances served from one
 * origin (`localhost:3000` today, another instance there tomorrow) never see
 * each other's tabs (#663). Minted on the first read in the parent and kept;
 * the job child and a failed write answer null (the browser then uses the
 * unscoped key, as before).
 */
export async function getOrCreateWorkspaceScopeId(): Promise<string | null> {
  const existing = await readSetting(KEY_WORKSPACE_SCOPE_ID);
  if (existing) return existing;
  if (isJobChild()) return null;
  try {
    // DO NOTHING on a race: whichever request wrote first wins, and both read it back.
    await rawQuery(
      'INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?) ON CONFLICT("key") DO NOTHING',
      [KEY_WORKSPACE_SCOPE_ID, randomUUID()],
    );
    const minted = await readSetting(KEY_WORKSPACE_SCOPE_ID);
    logger.debug('[InstanceSettings] Minted the workspace scope id', { minted: minted !== null });
    return minted;
  } catch (error) {
    logger.warn('[InstanceSettings] Could not mint the workspace scope id', { error: getErrorMessage(error) });
    return null;
  }
}

/**
 * The files the consoles' composers uploaded that the daily maintenance has
 * not settled yet, by link id (#1055). An unreadable ledger reads as empty:
 * a file with no mark is never swept.
 */
export async function getConsoleUploads(): Promise<ConsoleUploads> {
  return readJsonSetting(KEY_CONSOLE_UPLOADS, ConsoleUploadsSchema, {});
}

/**
 * Mark a stored file as a console upload. A ledger that cannot be read is left
 * as it is, and the call throws. Parent only: in the job child it
 * throws {@link InstanceSettingsWriteInChildError}.
 */
export async function recordConsoleUpload(linkId: string, entry: ConsoleUploadEntry): Promise<void> {
  await patchJsonSetting(KEY_CONSOLE_UPLOADS, ConsoleUploadsSchema, {}, (uploads) => ({ ...uploads, [linkId]: entry }));
  logger.debug('[InstanceSettings] Recorded a console upload', { linkId, folder: entry.folder });
}

/**
 * Take settled uploads off the ledger: sent, deleted, or the person's own now.
 * Parent only: in the job child it throws {@link InstanceSettingsWriteInChildError}.
 */
export async function forgetConsoleUploads(linkIds: readonly string[]): Promise<void> {
  if (isJobChild()) throw new InstanceSettingsWriteInChildError([KEY_CONSOLE_UPLOADS]);
  if (linkIds.length === 0) return;
  const settled = new Set(linkIds);
  let forgotten = 0;
  const left = await patchJsonSetting<ConsoleUploads>(KEY_CONSOLE_UPLOADS, ConsoleUploadsSchema, {}, (uploads) => {
    const entries = Object.entries(uploads);
    const kept = entries.filter(([linkId]) => !settled.has(linkId));
    forgotten = entries.length - kept.length;
    return forgotten === 0 ? uploads : Object.fromEntries(kept);
  });
  if (forgotten > 0) {
    logger.debug('[InstanceSettings] Forgot settled console uploads', { forgotten, left: Object.keys(left).length });
  }
}

/**
 * Read the version guard's tripwire (`highest_app_version`): the highest
 * Quilltap version that has opened this database, or null when never written
 * or unreadable. Written by `lib/startup/version-guard.ts`, which runs before
 * the backend exists; read here for the Almanack.
 */
export async function getHighestAppVersion(): Promise<string | null> {
  const version = await readSetting(KEY_HIGHEST_APP_VERSION);
  logger.debug('[InstanceSettings] Read the highest app version', { found: version !== null });
  return version;
}

/**
 * Every portable `instance_settings` row, in key order — the payload behind
 * the `instance-settings` export type ("move my setup"). Portability is by
 * declaration (refactor 4.17 spec 6, §5.5): a key of class `preference` or
 * `setting` in the registry travels; a `state` key (store pointers, timing,
 * the version tripwire, one-shot upgrade markers) and any key the registry
 * does not name never do. The export writer, its entity picker and the
 * System Tools picker all list from here.
 *
 * Returns [] when the table is missing (very old databases predating the
 * instance_settings provisioning migration), matching `dumpInstanceSettings`
 * in the backup service.
 */
export async function listPortableInstanceSettings(): Promise<
  Array<{ key: string; value: string }>
> {
  try {
    const rows =
      (await rawQuery<Array<{ key: string; value: string }>>(
        'SELECT "key", "value" FROM "instance_settings" ORDER BY "key"',
      )) ?? [];
    const portable = rows.filter((row) => isPortableInstanceSettingKey(row.key));
    logger.debug('[InstanceSettings] Listed the portable instance settings', {
      stored: rows.length,
      portable: portable.length,
    });
    return portable;
  } catch (error) {
    logger.warn('[InstanceSettings] Failed to list settings for export', {
      error: getErrorMessage(error),
    });
    return [];
  }
}

/**
 * Write one setting an Instance Settings import brought in, replacing the
 * instance's own value. Only a portable key is accepted (see
 * {@link listPortableInstanceSettings}); the value is validated against the
 * key's schema and stored as JSON, and the validated value is returned. The
 * importer (`importInstanceSettings`) has already swapped the ids inside it
 * for this instance's. Writes are serialized with the preference writer's.
 */
export async function writeImportedInstanceSetting(key: string, value: unknown): Promise<unknown> {
  if (!isPortableInstanceSettingKey(key)) {
    throw new Error(`"${key}" is not a setting that moves between instances`);
  }
  const validated = INSTANCE_SETTING_KEYS[key].schema.parse(value);
  await settingsWriteChain('instance', () => writeSetting(key, encodePreferenceValue(validated)));
  logger.debug('[InstanceSettings] Wrote an imported instance setting', {
    key,
    class: classOfInstanceSettingKey(key),
  });
  return validated;
}

// ============================================================================
// The instance-wide preferences: one reader, one writer
// ============================================================================

/**
 * Thrown by {@link updateInstanceSettings}, and by every setter of a JSON
 * setting, in the forked job child, before it touches the database. The parent
 * is the only database writer, and a job that changed a setting could not read
 * its own write back.
 */
export class InstanceSettingsWriteInChildError extends Error {
  constructor(fields: readonly string[]) {
    super(
      `Instance settings are written by the parent process only; a background job tried to write ${fields.join(', ') || 'nothing'}`,
    );
    this.name = 'InstanceSettingsWriteInChildError';
  }
}

/** The patch a write accepts: every field optional, none defaulted, each validated by its schema. */
const InstanceSettingsPatchSchema = patchSchemaOf(InstanceSettingsSchema);

/** `IN (…)` over the preference keys: the one statement the reader runs. */
const PREFERENCE_KEY_LIST = sqlInList(PREFERENCE_KEYS);
const SELECT_PREFERENCES =
  `SELECT "key", "value" FROM "instance_settings" WHERE "key" IN ${PREFERENCE_KEY_LIST.sql}`;

/** One settings write at a time for the instance. */
const settingsWriteChain = createKeyedLock('instance-settings.update');

/**
 * The parent's main connection, for the writer's transaction, loaded on the
 * first write. This module is imported nearly everywhere (every reader of a
 * setting, the job child included) and only the writer needs the SQLite
 * client, which brings the backend's whole module graph with it. A dynamic
 * import, kept so it loads once.
 */
let mainDb: Promise<typeof import('@/lib/database/repositories/main-db')> | null = null;
function loadMainDb(): Promise<typeof import('@/lib/database/repositories/main-db')> {
  mainDb ??= import('@/lib/database/repositories/main-db');
  return mainDb;
}

async function readPreferenceRows(): Promise<StoredSettingRow[]> {
  return (await rawQuery<StoredSettingRow[]>(SELECT_PREFERENCES, PREFERENCE_KEY_LIST.params)) ?? [];
}

/**
 * Every instance-wide preference, with the defaults before anything has been
 * saved. Never null. Read fresh on every call, with no cache: the job child
 * reads the parent's writes through its own read-only connection. A failed
 * read answers the defaults, with a warning; where a default would decide
 * something, read with {@link getInstanceSettingsOrThrow}.
 */
export async function getInstanceSettings(): Promise<InstanceSettings> {
  let rows: StoredSettingRow[];
  try {
    rows = await readPreferenceRows();
  } catch (error) {
    logger.warn('[InstanceSettings] Failed to read the instance settings; answering defaults', {
      error: getErrorMessage(error),
    });
    return defaultInstanceSettings();
  }
  logger.debug('[InstanceSettings] Read the instance settings', { storedKeys: rows.length });
  return assembleInstanceSettings(rows);
}

/**
 * {@link getInstanceSettings} for a caller that a default would mislead (a
 * budget, a retention window): a failed read throws, and so does a damaged
 * stored value of a field named in `require`. Any other damaged value reads as
 * its default, with a warning.
 */
export async function getInstanceSettingsOrThrow(
  { require = [] }: { require?: readonly InstanceSettingsField[] } = {},
): Promise<InstanceSettings> {
  let rows: StoredSettingRow[];
  try {
    rows = await readPreferenceRows();
  } catch (error) {
    logger.error('[InstanceSettings] Failed to read the instance settings', { error: getErrorMessage(error) });
    throw error;
  }
  const damaged = require.filter((field) => isPreferenceDamaged(rows, field));
  if (damaged.length > 0) {
    logger.error('[InstanceSettings] A required preference is damaged', { damaged });
    throw new Error(`These saved settings are damaged and cannot be read: ${damaged.join(', ')}`);
  }
  logger.debug('[InstanceSettings] Read the instance settings strictly', { storedKeys: rows.length, required: require });
  return assembleInstanceSettings(rows);
}

/**
 * The settings a change starts from: what the reader answers, but with the
 * good fields of a damaged one-column value instead of its default. (The
 * reader already takes a group field by field.)
 */
function settingsToChange(stored: ReadonlyMap<string, string>): InstanceSettings {
  const settings = assembleInstanceSettings([...stored].map(([key, value]) => ({ key, value }))) as Record<string, unknown>;
  for (const key of PREFERENCE_VALUE_KEYS) {
    const raw = stored.get(key);
    if (raw === undefined) continue;
    const entry = INSTANCE_SETTING_KEYS[key];
    settings[key] = salvageSetting(key, entry.schema, entry.default, raw);
  }
  return settings as InstanceSettings;
}

/**
 * Write a patch of instance-wide preferences and return the new settings.
 * A one-column field is replaced whole (a nested object included); the
 * fields of a group key are written one by one over what is stored. Each
 * value is validated against its schema first, and every touched key is
 * written in one transaction; writes for the instance are serialized. Every
 * open window is then told to read its settings again. Parent only: in the job child it throws {@link InstanceSettingsWriteInChildError}.
 *
 * A patch that depends on what is stored (part of a one-column value) is a
 * function of the settings as they stand inside the transaction, never an
 * object made from an earlier read. Such a function is given the good fields
 * of a damaged value ({@link salvageSetting}), and must be synchronous.
 */
export async function updateInstanceSettings(
  change: InstanceSettingsPatch | ((current: InstanceSettings) => InstanceSettingsPatch),
): Promise<InstanceSettings> {
  let fields = typeof change === 'function' ? [] : Object.keys(change);
  if (isJobChild()) {
    logger.warn('[InstanceSettings] Refused a settings write in the job child', { fields });
    throw new InstanceSettingsWriteInChildError(fields);
  }
  // A ready-made patch is refused before the database is touched.
  const ready = typeof change === 'function' ? null : (InstanceSettingsPatchSchema.parse(change) as InstanceSettingsPatch);
  logger.debug('[InstanceSettings] Updating instance settings', { fields, fromCurrent: ready === null });
  const { runAtomicallyOnMainDb } = await loadMainDb();
  const updated = await settingsWriteChain('instance', async () =>
    runAtomicallyOnMainDb('Instance settings', (db) => {
      const select = db.prepare(SELECT_PREFERENCES);
      const stored = new Map(
        (select.all(...PREFERENCE_KEY_LIST.params) as StoredSettingRow[]).map((row) => [row.key, row.value]),
      );
      const currentGroups: Partial<Record<PreferenceGroupKey, Partial<InstanceSettings>>> = {};
      for (const group of PREFERENCE_GROUP_KEYS) {
        const raw = stored.get(group);
        if (raw === undefined) continue;
        try {
          currentGroups[group] = readGroupFields(group, JSON.parse(raw));
        } catch {
          // Unreadable: the write starts the group afresh from the patch.
          logger.warn('[InstanceSettings] A stored preference group is not valid JSON; rewriting it', { key: group });
        }
      }
      let validated = ready;
      if (typeof change === 'function') {
        validated = InstanceSettingsPatchSchema.parse(change(settingsToChange(stored))) as InstanceSettingsPatch;
        fields = Object.keys(validated);
      }
      const values = preferenceValuesOfPatch(validated ?? {}, currentGroups);
      const upsert = db.prepare(UPSERT_SETTING);
      for (const [key, value] of values) upsert.run(key, encodePreferenceValue(value));
      logger.debug('[InstanceSettings] Wrote instance settings', { keys: [...values.keys()] });
      return assembleInstanceSettings(select.all(...PREFERENCE_KEY_LIST.params) as StoredSettingRow[]);
    }),
  );
  if (fields.length > 0) publishSettingsChanged(fields);
  return updated;
}

export {
  INSTANCE_SETTING_KEYS,
  InstanceSettingsSchema,
  classOfInstanceSettingKey,
  defaultInstanceSettings,
} from './keys';
export { isPortableInstanceSettingKey } from './portable';
export type {
  ConsoleUploadEntry,
  ConsoleUploads,
  InstanceSettingClass,
  InstanceSettingKey,
  InstanceSettings,
  InstanceSettingsField,
  InstanceSettingsPatch,
} from './keys';

// Re-export the schema for callers that want to validate independently.
export {
  BrahmaConsoleSettingsSchema,
  CalliopeSettingsSchema,
  HistorySettingsSchema,
  CharacterGenerationSettingsSchema,
  CharacterLogSettingsSchema,
  ChatParallelCallsSettingsSchema,
  DataRetentionSettingsSchema,
  MemoryConsolidationSettingsSchema,
  MemoryExtractionLimitsSchema,
  MemoryExtractionModeSettingsSchema,
  MemoryMaintenanceSettingsSchema,
  MemoryRecallSettingsSchema,
  TabooSettingsSchema,
  WebSearchSettingsSchema,
};
export type {
  BrahmaConsoleSettings,
  CalliopeSettings,
  HistorySettings,
  CharacterGenerationSettings,
  CharacterLogSettings,
  ChatParallelCallsSettings,
  DataRetentionSettings,
  MemoryConsolidationSettings,
  MemoryExtractionLimits,
  MemoryExtractionModeSettings,
  MemoryMaintenanceSettings,
  MemoryRecallSettings,
  TabooSettings,
  WebSearchSettings,
};
