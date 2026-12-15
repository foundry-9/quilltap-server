/**
 * What an Instance Settings import does with one archived setting
 * (refactor 4.17 spec 6, §5.5 and §8 item 11). The import writes by this
 * plan and the preview describes it, so the two cannot disagree.
 *
 *  1. A key that is not portable (a `state` key such as a one-shot upgrade
 *     marker, or a key this version does not know) is skipped.
 *  2. The value is parsed with its key's schema; a value that fails is
 *     skipped with a warning.
 *  3. Each id inside it is swapped for the receiving instance's:
 *     - a built-in roleplay template id is kept (it is the same everywhere);
 *     - with a `refs` name, the receiving row of that kind and name supplies
 *       the id;
 *     - without one (an archive from before 4.17, or an id that named nothing
 *       when exported), an id the receiving instance has is kept;
 *     - otherwise the field is cleared to its default, with a warning that
 *       says to import the profiles (templates, tags) first.
 *     `tagStyles` entries are re-keyed by tag name and dropped when the tag
 *     is missing; per-character cap overrides are kept only for characters
 *     the instance has. Each key's drops are counted in one warning.
 *
 * @module import/quilltap-import/instance-setting-plan
 */

import { logger } from '@/lib/logger';
import { isBuiltInRoleplayTemplateId } from '@/lib/roleplay-templates/built-in-ids';
import {
  decodePortableInstanceSetting,
  instanceSettingIdOccurrences,
  isPortableInstanceSettingKey,
  mapEntryPath,
  readAtPath,
  writeAtPath,
  type InstanceSettingIdOccurrence,
} from '@/lib/instance-settings/portable';
import type { InstanceSettingIdField, InstanceSettingIdKind } from '@/lib/instance-settings/keys';
import type { InstanceSettingNameIndex } from '@/lib/export/instance-setting-names';
import type { ExportedInstanceSetting, InstanceSettingRef } from '@/lib/export/types';
import { withImportedGlyph } from './import-glyphs';

const moduleLogger = logger.child({ module: 'import:instance-setting-plan' });

/** A reference the receiving instance could not supply, as the preview shows it. */
export interface MissingInstanceSettingReference {
  kind: InstanceSettingIdKind;
  /** The archived name, when the archive carried one. */
  name?: string;
}

export type InstanceSettingImportPlan =
  /** Not a setting that moves between instances: neither written nor warned about. */
  | { action: 'skip'; key: string }
  /** A value its key's schema refuses: not written. */
  | { action: 'invalid'; key: string; warning: string }
  /** Written as `value`; `warnings` name each choice left at its default. */
  | {
      action: 'write';
      key: string;
      value: unknown;
      warnings: string[];
      missing: MissingInstanceSettingReference[];
    };

const NOUN: Record<InstanceSettingIdKind, string> = {
  connectionProfile: 'connection profile',
  imageProfile: 'image profile',
  roleplayTemplate: 'roleplay template',
  tag: 'tag',
  character: 'character',
};

const IMPORT_FIRST: Record<InstanceSettingIdKind, string> = {
  connectionProfile: 'Import your profiles first, then import the settings again.',
  imageProfile: 'Import your profiles first, then import the settings again.',
  roleplayTemplate: 'Import your roleplay templates first, then import the settings again.',
  tag: 'Import your tags first, then import the settings again.',
  character: 'Import those characters first, then import the settings again.',
};

/** What one entry of a map keyed by id is called in a warning. */
const MAP_ENTRY: Record<InstanceSettingIdKind, [singular: string, plural: string]> = {
  connectionProfile: ['entry', 'entries'],
  imageProfile: ['entry', 'entries'],
  roleplayTemplate: ['entry', 'entries'],
  tag: ['tag style', 'tag styles'],
  character: ['per-character cap override', 'per-character cap overrides'],
};

function missingWarning(key: string, kind: InstanceSettingIdKind, name: string | undefined, id: string): string {
  const what = name !== undefined ? `the ${NOUN[kind]} "${name}"` : `the ${NOUN[kind]} it names (${id})`;
  return (
    `Instance setting "${key}": ${what} is not on this instance, so that choice was left at its default. ` +
    IMPORT_FIRST[kind]
  );
}

function droppedEntriesWarning(key: string, kind: InstanceSettingIdKind, count: number): string {
  const [singular, plural] = MAP_ENTRY[kind];
  const entries = count === 1 ? `1 ${singular} names a ${NOUN[kind]} that is` : `${count} ${plural} name ${NOUN[kind]}s that are`;
  return `Instance setting "${key}": ${entries} not on this instance and ${count === 1 ? 'was' : 'were'} left out. ${IMPORT_FIRST[kind]}`;
}

/** The receiving instance's id for one archived id, or null when it has none. */
async function resolveId(
  kind: InstanceSettingIdKind,
  id: string,
  ref: InstanceSettingRef | undefined,
  names: InstanceSettingNameIndex,
): Promise<string | null> {
  if (kind === 'roleplayTemplate' && isBuiltInRoleplayTemplateId(id)) return id;
  // Characters are matched by id only (spec §8 item 11).
  if (ref && kind !== 'character') return names.idOfName(kind, ref.name);
  return (await names.has(kind, id)) ? id : null;
}

/** Decide what to do with one archived setting. Reads the receiving instance's rows through `names`. */
export async function planInstanceSettingImport(
  setting: ExportedInstanceSetting,
  names: InstanceSettingNameIndex,
): Promise<InstanceSettingImportPlan> {
  const { key } = setting;
  if (!isPortableInstanceSettingKey(key)) {
    moduleLogger.debug('Skipping an instance setting that does not move between instances', { key });
    return { action: 'skip', key };
  }

  const decoded = decodePortableInstanceSetting(key, setting.value);
  if (!decoded.ok) {
    moduleLogger.debug('An archived instance setting failed its schema', { key, reason: decoded.reason });
    return {
      action: 'invalid',
      key,
      warning: `Instance setting "${key}" was not imported: ${decoded.reason}.`,
    };
  }

  const refs = new Map<string, InstanceSettingRef>();
  for (const ref of setting.refs ?? []) refs.set(`${ref.kind}:${ref.path}`, ref);
  const refFor = (occurrence: InstanceSettingIdOccurrence) => refs.get(`${occurrence.kind}:${occurrence.path}`);

  let value = decoded.value;
  const warnings: string[] = [];
  const missing: MissingInstanceSettingReference[] = [];

  // Group the occurrences by their field: a map's entries are rebuilt together.
  const byField = new Map<InstanceSettingIdField, InstanceSettingIdOccurrence[]>();
  for (const occurrence of instanceSettingIdOccurrences(key, value)) {
    const list = byField.get(occurrence.field) ?? [];
    list.push(occurrence);
    byField.set(occurrence.field, list);
  }

  for (const [field, occurrences] of byField) {
    if (field.mapKeys) {
      const map = readAtPath(value, field.path) as Record<string, unknown>;
      const rebuilt: Record<string, unknown> = {};
      let dropped = 0;
      for (const occurrence of occurrences) {
        const ref = refFor(occurrence);
        const target = await resolveId(field.kind, occurrence.id, ref, names);
        if (target === null) {
          dropped++;
          missing.push({ kind: field.kind, ...(ref && { name: ref.name }) });
          continue;
        }
        rebuilt[target] = map[occurrence.id];
      }
      value = writeAtPath(value, field.path, rebuilt);
      if (dropped > 0) warnings.push(droppedEntriesWarning(key, field.kind, dropped));
      moduleLogger.debug('Matched an instance setting map keyed by id', {
        key,
        path: mapEntryPath(field.path, '*'),
        kept: Object.keys(rebuilt).length,
        dropped,
      });
      continue;
    }

    for (const occurrence of occurrences) {
      const ref = refFor(occurrence);
      const target = await resolveId(field.kind, occurrence.id, ref, names);
      if (target === occurrence.id) continue;
      value = writeAtPath(value, field.path, target);
      if (target === null) {
        warnings.push(missingWarning(key, field.kind, ref?.name, occurrence.id));
        missing.push({ kind: field.kind, ...(ref && { name: ref.name }) });
      }
      moduleLogger.debug('Matched an id inside an instance setting', {
        key,
        path: field.path,
        kind: field.kind,
        byName: Boolean(ref),
        found: target !== null,
      });
    }
  }

  // The legacy `tagStyles` map carries a tag style per entry: each one's SVG
  // glyph is cleaned or dropped like an imported tag's.
  if (key === 'tagStyles' && value && typeof value === 'object') {
    const styles: Record<string, unknown> = {};
    for (const [tagId, style] of Object.entries(value as Record<string, unknown>)) {
      styles[tagId] =
        style && typeof style === 'object'
          ? withImportedGlyph(style, 'svg', { surface: 'tagStyles', id: tagId, label: `a tag style in "${key}"` }, warnings)
          : style;
    }
    value = styles as typeof value;
  }

  return { action: 'write', key, value, warnings, missing };
}
