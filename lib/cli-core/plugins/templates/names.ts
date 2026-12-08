/**
 * The names a new plugin is given: its package name, and the identifiers the
 * templates derive from it (a tool name, a provider name, an abbreviation, a
 * title). Used by `quilltap plugins create`.
 *
 * @module cli-core/plugins/templates/names
 */

import { isReservedToolName } from '../../../constants/reserved-tool-names';

/** The kinds `quilltap plugins create` writes. */
export const PLUGIN_KINDS = ['tool', 'provider', 'search', 'moderation', 'system-prompt'] as const;
export type PluginKind = (typeof PLUGIN_KINDS)[number];

/**
 * A plugin package name the scanner and the manifest schema both accept:
 * `qtap-plugin-<words>` or `@scope/qtap-plugin-<words>`, lower-case words
 * joined by single hyphens.
 */
export const PLUGIN_NAME_PATTERN = /^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9]+(-[a-z0-9]+)*$/;

/** Whether `name` is a plugin package name `create` can use. */
export function isPluginName(name: string): boolean {
  return PLUGIN_NAME_PATTERN.test(name);
}

/**
 * A plugin name from a folder name: kept when it already is one, else the
 * folder name's words after `qtap-plugin-` (`Weather Desk` → `qtap-plugin-weather-desk`).
 * Null when nothing usable is left.
 */
export function pluginNameFromFolder(folderName: string): string | null {
  if (isPluginName(folderName)) return folderName;
  const words = folderName
    .toLowerCase()
    .replace(/^qtap-plugin-/, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  const name = `qtap-plugin-${words.join('-')}`;
  return isPluginName(name) ? name : null;
}

/** The words after `qtap-plugin-`, without any scope: `weather-desk`. */
export function pluginSlug(name: string): string {
  return name.replace(/^@[a-z0-9-]+\//, '').replace(/^qtap-plugin-/, '');
}

/** The folder name a plugin is linked under in a plugins folder: `@scope/x` → `@scope--x`. */
export function pluginFolderName(name: string): string {
  return name.replace('/', '--');
}

/** `Weather Desk` from `qtap-plugin-weather-desk`. */
export function pluginTitle(name: string): string {
  return pluginSlug(name)
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** A tool name (`weather_desk`): lower case, underscores, not a built-in's. */
export function pluginToolName(name: string): string {
  let tool = pluginSlug(name).replace(/-/g, '_');
  if (!/^[a-z]/.test(tool)) tool = `t_${tool}`;
  tool = tool.slice(0, 45);
  return isReservedToolName(tool) ? `${tool}_tool` : tool;
}

/** A provider identifier (`WEATHER_DESK`): upper case, underscores, starting with a letter. */
export function pluginProviderName(name: string): string {
  const id = pluginSlug(name).toUpperCase().replace(/-/g, '_');
  return /^[A-Z]/.test(id) ? id : `P_${id}`;
}

/** A 2–4 character badge (`WD`), from the initials, padded from the first word. */
export function pluginAbbreviation(name: string): string {
  const words = pluginSlug(name).split('-');
  let abbreviation = words.map((w) => w.charAt(0)).join('');
  if (abbreviation.length < 2) abbreviation = words.join('').slice(0, 3);
  return abbreviation.padEnd(2, 'X').slice(0, 4).toUpperCase();
}
