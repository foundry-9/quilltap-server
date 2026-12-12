/**
 * Reserved tool names, for plugins whose tools are named at run time.
 *
 * The host refuses a plugin tool whose name belongs to one of its own tools,
 * and lends the check as a host service, so the list lives in the host alone.
 * A plugin that names its tools at run time (MCP, from its servers) asks
 * before it offers a name, and renames on a yes.
 *
 * @module @quilltap/plugin-sdk/runtime/reserved-names
 */

import { readHostServices } from '@quilltap/plugin-sdk';

/**
 * Whether a tool name is reserved for one of Quilltap's own tools.
 *
 * Asks the host. Outside Quilltap, or under a host too old to provide the
 * check, nothing is reserved and the answer is `false`.
 *
 * @param name A tool name the plugin is about to offer
 */
export function isReservedToolName(name: string): boolean {
  const check = readHostServices().isReservedToolName;
  return check ? check(name) === true : false;
}
