/**
 * The words the Salon sidebar puts on an Inherit choice: what Inherit gives
 * and where it comes from, read from the chat GET's `inheritedSettings`
 * (the chat-setting ladder with the chat rung skipped).
 *
 * "Inherit (on, from project Harbour Lights)", "Inherit (off, from Settings)",
 * "Inherit (off, default)". Without `inheritedSettings` (an older answer, or
 * before the chat has loaded) the option reads plain "Inherit".
 *
 * Pure: no hooks, no fetching.
 *
 * @module components/chat/inherited-setting-label
 */

import type { InheritedChatSetting } from '@/lib/settings/chat-ladder'

/** Where an inherited value comes from, as the sidebar says it. */
export function inheritedSourceText(inherited: Pick<InheritedChatSetting, 'source' | 'sourceName'>): string {
  switch (inherited.source) {
    case 'project':
      return inherited.sourceName ? `from project ${inherited.sourceName}` : 'from the project'
    case 'character':
      return inherited.sourceName ? `from character ${inherited.sourceName}` : 'from the character'
    case 'instance':
      return 'from Settings'
    case 'default':
      return 'default'
    default:
      // The chat rung is skipped when Inherit is resolved; nothing to name.
      return ''
  }
}

/** "on, from project Harbour Lights" — the value, then where it comes from. */
function inheritedDetail(inherited: Pick<InheritedChatSetting, 'source' | 'sourceName'>, valueText: string): string {
  const source = inheritedSourceText(inherited)
  return source ? `${valueText}, ${source}` : valueText
}

/** The Inherit option's label: "Inherit (on, from project Harbour Lights)", or "Inherit" when unknown. */
export function inheritOptionLabel(
  inherited: Pick<InheritedChatSetting, 'source' | 'sourceName'> | null | undefined,
  valueText: string,
): string {
  if (!inherited) return 'Inherit'
  return `Inherit (${inheritedDetail(inherited, valueText)})`
}

/** A note for a control with no Inherit option of its own: "Inherited (on, from Settings)". */
export function inheritedNote(
  inherited: Pick<InheritedChatSetting, 'source' | 'sourceName'>,
  valueText: string,
): string {
  return `Inherited (${inheritedDetail(inherited, valueText)})`
}

/** "on" / "off" for an inherited switch. */
export function onOffText(value: unknown, onText = 'on', offText = 'off'): string {
  return value ? onText : offText
}
