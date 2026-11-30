/**
 * A custom tool's effect on the world, derived from its definition.
 *
 * A custom tool is `read` unless it carries effects — a `state` / `progress`
 * write, a wardrobe or inventory gesture, a log line, or a filing — in which
 * case it is `write`. Rolling, consulting an LLM (researched or not: research
 * only reads) and posting the outcome are reporting, not side effects. No
 * custom tool deletes anything, so none is `destroy`.
 *
 * Pure and client-safe: the Workbench shows the derived effect, the bid prompt
 * lists it, and `run_custom`'s computed effect and the trigger runner enforce it.
 *
 * @module pascal/tool-effect
 */

import type { ToolEffect } from '@/lib/tools/effect-types';
import { effectKindOf, type QtapCustomTool } from './custom-tool.types';

export function customToolEffect(definition: Pick<QtapCustomTool, 'effects'>): ToolEffect {
  // Every kind of effect changes something: a value, an outfit, a bag, the log, a store.
  const writes = (definition.effects ?? []).some((effect) => effectKindOf(effect) !== null);
  return writes ? 'write' : 'read';
}

/** Custom tool name → derived effect, for a resolved roster. */
export function customToolEffectMap(
  tools: Iterable<{ name: string; definition: Pick<QtapCustomTool, 'effects'> }>
): Map<string, ToolEffect> {
  const map = new Map<string, ToolEffect>();
  for (const tool of tools) map.set(tool.name, customToolEffect(tool.definition));
  return map;
}
