/**
 * Tool names that were renamed — the one table.
 *
 * A stored list of tool names (a chat's `disabledTools`, a project's
 * `defaultDisabledTools`, either one arriving in an import or a restore) may
 * still hold a name from before a rename. {@link currentToolNames} reads such
 * a list as it stands today, so a tool switched off under its old name stays
 * off. It has two readers: `buildTools` (the enforcement) and the
 * tool-settings draft (so the dialog shows the truth, and the next save
 * writes the current name). The pseudo-tool parsers spread the same table
 * into their alias maps, so a model that still writes the old name is
 * understood.
 *
 * A former name is never given to another tool. This module imports nothing
 * and is safe in the browser.
 *
 * @module tools/former-names
 */

/** Former name → current name. */
export const FORMER_TOOL_NAMES: Readonly<Record<string, string>> = {
  attach_image: 'show_image',
};

/** The name a tool goes by today. A name that was never renamed is returned as it is. */
export function currentToolName(name: string): string {
  return Object.prototype.hasOwnProperty.call(FORMER_TOOL_NAMES, name) ? FORMER_TOOL_NAMES[name] : name;
}

/** A stored list of tool names read as today's names, in order, without duplicates. */
export function currentToolNames(names: readonly string[]): string[] {
  return Array.from(new Set(names.map(currentToolName)));
}
