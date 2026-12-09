/**
 * The `chat_settings` row, read the one way every instance reader reads it.
 *
 * An instance can hold more than one row for a user (#120 minted one per
 * load), and `UNIQUE("userId")` lets it keep rows for retired user ids
 * (#207). Which row speaks for the instance, and how a row with a refused
 * field is repaired, is decided here: by the repository's reads today, and by
 * the fold migration and restore once the row folds into `instance_settings`
 * keys (refactor 4.17 spec 6, §5.3).
 *
 * Pure apart from the logger: no database.
 *
 * @module instance-settings/legacy-row
 */

import { logger } from '@/lib/logger';
import { ChatSettingsSchema, type ChatSettings } from '@/lib/schemas/settings.types';
import {
  PREFERENCE_GROUP_FIELDS,
  PREFERENCE_GROUP_KEYS,
  PREFERENCE_VALUE_KEYS,
  defaultInstanceSettings,
  type PreferenceKey,
} from './keys';

/** Fields a stored row cannot be repaired without; a refusal here drops the row. */
const IDENTITY_FIELDS = new Set(['id', 'userId', 'createdAt', 'updatedAt']);

/**
 * Validate a stored row, repairing any top-level field the schema refuses
 * (a legacy or imported value — the write paths all validate) to its default
 * instead of discarding the whole row. Returns null only when an identity
 * field is refused. The repair is in memory; the next `update` of the row
 * writes it back.
 */
export function repairLegacyRow(row: unknown): ChatSettings | null {
  const first = ChatSettingsSchema.safeParse(row);
  if (first.success) return first.data;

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
  const shape = ChatSettingsSchema.shape as Record<string, { safeParse(value: unknown): { success: boolean } }>;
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

  const second = ChatSettingsSchema.safeParse(record);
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
  return second.data;
}

function updatedAtOf(row: unknown): string {
  const value = (row as { updatedAt?: unknown } | null)?.updatedAt;
  return typeof value === 'string' ? value : '';
}

/**
 * The row that speaks for its user among `rows`: newest `updatedAt` first,
 * the first that passes the row schema wins; if none passes, the newest that
 * can be repaired field by field ({@link repairLegacyRow}). Null when `rows`
 * is empty or no row can be repaired. Never an unordered "first row".
 */
export function pickInstanceRow(rows: readonly unknown[]): ChatSettings | null {
  // A stable sort, newest first; rows already in that order keep it.
  const ordered = [...rows].sort((a, b) => updatedAtOf(b).localeCompare(updatedAtOf(a)));
  if (ordered.length > 1) {
    logger.debug('Multiple chat settings rows; reading newest valid', { rowCount: ordered.length });
  }
  for (const row of ordered) {
    const parsed = ChatSettingsSchema.safeParse(row);
    if (parsed.success) return parsed.data;
  }
  for (const row of ordered) {
    const repaired = repairLegacyRow(row);
    if (repaired) return repaired;
  }
  return null;
}

/**
 * The preference keys a row folds into: each one-column key takes its column's
 * value; each group key takes an object of its columns. The row's identity
 * fields and its two deprecated columns are not carried. A column the row
 * does not hold is absent from its group (the group schema fills it) and an
 * absent one-column value is left out, so it reads as the key's default.
 */
export function legacyRowToKeys(row: ChatSettings): Partial<Record<PreferenceKey, unknown>> {
  const source = row as Record<string, unknown>;
  const keys: Partial<Record<PreferenceKey, unknown>> = {};
  for (const key of PREFERENCE_VALUE_KEYS) {
    if (source[key] !== undefined) keys[key] = source[key];
  }
  for (const group of PREFERENCE_GROUP_KEYS) {
    const value: Record<string, unknown> = {};
    for (const field of PREFERENCE_GROUP_FIELDS[group]) {
      if (source[field] !== undefined) value[field] = source[field];
    }
    keys[group] = value;
  }
  return keys;
}
