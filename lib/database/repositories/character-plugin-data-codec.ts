/**
 * Storage codec for `character_plugin_data.data`, which holds any JSON value.
 *
 * The schema says `unknown`, so the column classifier gives it no codec: an
 * object was stored as JSON text and came back as that text, `true` came back
 * as `"1.0"`, and `null` was refused by the column. The general JSON codec does
 * not fit either: it stores `null` as SQL NULL and drops text that is not JSON.
 * `CharacterPluginDataRepository` therefore stores every value as JSON text and
 * decodes it on every read.
 *
 * A row from before 5.1 may hold a plain string. Text that is not JSON is that
 * string. An old string that happens to be JSON (`42`) cannot be told from an
 * encoded value and reads as the value; an old `true` or `false` was stored as
 * a number and reads as 1 or 0.
 *
 * @module database/repositories/character-plugin-data-codec
 */

import { parseJsonOr } from '@/lib/utils/safe-json';

/** Encode a value as the JSON text the column stores. */
export function encodePluginData(value: unknown): string {
  const text: string | undefined = JSON.stringify(value);
  if (text === undefined) {
    throw new TypeError('Character plugin data must be a JSON value');
  }
  return text;
}

/** The value that stored text stands for. */
export function decodePluginData(stored: unknown): unknown {
  // Text that is not JSON is a plain string from before 5.1.
  return typeof stored === 'string' ? parseJsonOr<unknown>(stored, stored) : stored;
}

/** What a backup or an export says about the plugin data in it. */
export interface PluginDataArchiveManifest {
  /**
   * Set when each plugin data value in the archive is the value the plugin
   * saved. Without it an older build wrote the archive, and a value is the text
   * its row held: an object is a string of JSON.
   */
  characterPluginDataDecoded?: true;
}

/**
 * The value an archive carries for one entry. A restore and an import both ask
 * here, so that an older archive's text is not stored as a string once more.
 */
export function archivedPluginData(value: unknown, manifest: PluginDataArchiveManifest | null | undefined): unknown {
  return manifest?.characterPluginDataDecoded === true ? value : decodePluginData(value);
}
