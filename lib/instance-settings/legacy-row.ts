/**
 * The retired `chat_settings` row, read the one way every instance reader
 * read it.
 *
 * Until 4.17 the instance-wide preferences were a row per user in
 * `chat_settings`; `fold-chat-settings-into-instance-settings-v1` moved them
 * into `instance_settings` keys (refactor 4.17 spec 6, §5.3), and
 * `drop-chat-settings-table-v1` (4.18) dropped the table. Archives of backup
 * formats 1–4 still carry the row in `data/chat-settings.json`, and restore
 * reads them permanently. An instance can hold more than one row for a
 * user (#120 minted one per load), and `UNIQUE("userId")` let it keep rows
 * for retired user ids (#207). Which row speaks for the instance, how a row
 * with a refused field is repaired, and how a row becomes keys is decided
 * here, for the fold (and the drop, which folds first when the fold is
 * unrecorded) and for restore.
 *
 * Pure apart from the logger: no database.
 *
 * @module instance-settings/legacy-row
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import { InstanceSettingsSchema, type InstanceSettings } from '@/lib/schemas/settings.types';
import { TimestampSchema, UUIDSchema } from '@/lib/schemas/common.types';
import {
  INSTANCE_SETTING_KEYS,
  PREFERENCE_GROUP_FIELDS,
  PREFERENCE_GROUP_KEYS,
  PREFERENCE_VALUE_KEYS,
  defaultInstanceSettings,
  type PreferenceKey,
} from './keys';

/**
 * The retired row: the instance settings and the row's four identity fields.
 * The schema the fold read the table's rows with and restore reads archived
 * rows with; nothing writes such a row any more.
 */
export const LegacyChatSettingsRowSchema = InstanceSettingsSchema.extend({
  id: UUIDSchema,
  userId: UUIDSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type LegacyChatSettingsRow = z.infer<typeof LegacyChatSettingsRowSchema>;

/** Fields a stored row cannot be repaired without; a refusal here drops the row. */
const IDENTITY_FIELDS = new Set(['id', 'userId', 'createdAt', 'updatedAt']);

/**
 * Validate a stored row, repairing any top-level field the schema refuses
 * (a legacy or imported value — the write paths all validate) to its default
 * instead of discarding the whole row. Returns null only when an identity
 * field is refused. The repair is in memory; the next `update` of the row
 * writes it back.
 */
export function repairLegacyRow(row: unknown): LegacyChatSettingsRow | null {
  return repairAgainst(LegacyChatSettingsRowSchema, row);
}

type ObjectSchema = typeof LegacyChatSettingsRowSchema | typeof InstanceSettingsSchema;

function repairAgainst<S extends ObjectSchema>(schema: S, row: unknown): z.infer<S> | null {
  const first = schema.safeParse(row);
  if (first.success) return first.data as z.infer<S>;

  const record = { ...(row as Record<string, unknown>) };
  const refused = [...new Set(first.error.issues.map((issue) => String(issue.path[0] ?? '')))];
  if (refused.some((field) => field === '' || IDENTITY_FIELDS.has(field))) {
    logger.error('Chat settings row refused on an identity field; cannot repair', {
      chatSettingsId: record.id,
      refusedFields: refused,
    });
    return null;
  }

  const defaults = defaultInstanceSettings() as Record<string, unknown>;
  const shape = schema.shape as Record<string, { safeParse(value: unknown): { success: boolean } }>;
  for (const field of refused) {
    if (field in defaults) {
      record[field] = defaults[field];
    } else if (shape[field]?.safeParse(null).success) {
      // Null clears a nullable field on write-back; an undefined would
      // leave the refused value in its column.
      record[field] = null;
    } else {
      delete record[field];
    }
  }

  const second = schema.safeParse(record);
  if (!second.success) {
    logger.error('Chat settings row could not be repaired', {
      chatSettingsId: record.id,
      refusedFields: refused,
      error: second.error.message,
    });
    return null;
  }
  logger.warn('Chat settings row held refused values; read them as defaults', {
    chatSettingsId: record.id,
    userId: record.userId,
    refusedFields: refused,
  });
  return second.data as z.infer<S>;
}

function updatedAtOf(row: unknown): string {
  const value = (row as { updatedAt?: unknown } | null)?.updatedAt;
  return typeof value === 'string' ? value : '';
}

function pickAgainst<S extends ObjectSchema>(schema: S, rows: readonly unknown[]): z.infer<S> | null {
  // A stable sort, newest first; rows already in that order keep it.
  const ordered = [...rows].sort((a, b) => updatedAtOf(b).localeCompare(updatedAtOf(a)));
  if (ordered.length > 1) {
    logger.debug('Multiple chat settings rows; reading newest valid', { rowCount: ordered.length });
  }
  for (const row of ordered) {
    const parsed = schema.safeParse(row);
    if (parsed.success) return parsed.data as z.infer<S>;
  }
  for (const row of ordered) {
    const repaired = repairAgainst(schema, row);
    if (repaired) return repaired;
  }
  return null;
}

/**
 * The row that speaks for its user among `rows`: newest `updatedAt` first,
 * the first that passes the row schema wins; if none passes, the newest that
 * can be repaired field by field ({@link repairLegacyRow}). Null when `rows`
 * is empty or no row can be repaired. Never an unordered "first row".
 */
export function pickInstanceRow(rows: readonly unknown[]): LegacyChatSettingsRow | null {
  return pickAgainst(LegacyChatSettingsRowSchema, rows);
}

/**
 * {@link pickInstanceRow} for an archived row (`data/chat-settings.json`):
 * the same order and the same repair, judged on the settings alone. A row's
 * own id, owner and creation time mean nothing once it becomes keys, so a
 * hand-edited or truncated archive whose row lacks them still restores its
 * settings; `updatedAt` still orders the rows.
 */
export function pickArchivedSettings(rows: readonly unknown[]): InstanceSettings | null {
  const settingsOnly = rows.map((row) => {
    const { id: _id, userId: _userId, createdAt: _createdAt, ...rest } = row as Record<string, unknown>;
    return rest;
  });
  return pickAgainst(InstanceSettingsSchema, settingsOnly);
}

/**
 * The preference keys a row folds into: each one-column key takes its column's
 * value; each group key takes an object of its columns. Every one of the 25
 * keys is answered: a value the row does not hold (an optional column left
 * empty) is the key's default, which is what a reader got from the row. The
 * row's identity fields and its two deprecated columns are not carried.
 */
export function legacyRowToKeys(row: LegacyChatSettingsRow | InstanceSettings): Record<PreferenceKey, unknown> {
  const source = row as Record<string, unknown>;
  const keys: Partial<Record<PreferenceKey, unknown>> = {};
  for (const key of PREFERENCE_VALUE_KEYS) {
    keys[key] = source[key] !== undefined ? source[key] : cloneJson(INSTANCE_SETTING_KEYS[key].default);
  }
  for (const group of PREFERENCE_GROUP_KEYS) {
    const value: Record<string, unknown> = {};
    for (const field of PREFERENCE_GROUP_FIELDS[group]) {
      if (source[field] !== undefined) value[field] = source[field];
    }
    keys[group] = value;
  }
  return keys as Record<PreferenceKey, unknown>;
}

function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** Which stored columns of the row hold JSON text and which hold 0/1 booleans. */
export interface LegacyRowColumnKinds {
  jsonColumns: readonly string[];
  booleanColumns: readonly string[];
}

/**
 * A row as SQLite stores it, decoded the way the row's repository decoded
 * it: JSON columns parsed, 0/1 booleans made booleans, and NULL read as
 * absent (so an optional column reads as unset). For a reader of the raw
 * table, such as the fold migration; `kinds` comes from the row schema
 * (`classifySchemaColumns('chat_settings', LegacyChatSettingsRowSchema)`).
 */
export function decodeStoredLegacyRow(
  stored: Record<string, unknown>,
  kinds: LegacyRowColumnKinds,
): Record<string, unknown> {
  const json = new Set(kinds.jsonColumns);
  const booleans = new Set(kinds.booleanColumns);
  const row: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(stored)) {
    if (value === null || value === undefined) continue;
    if (json.has(column) && typeof value === 'string') {
      try {
        row[column] = JSON.parse(value);
      } catch {
        // Left as text: the schema refuses it and the repair reads the default.
        logger.warn('Stored chat settings column is not valid JSON', { column, valueLength: value.length });
        row[column] = value;
      }
    } else if (booleans.has(column) && typeof value === 'number') {
      row[column] = value === 1;
    } else {
      row[column] = value;
    }
  }
  return row;
}
