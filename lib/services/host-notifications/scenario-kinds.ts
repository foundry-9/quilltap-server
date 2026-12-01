/**
 * The Host's scenario message kinds.
 *
 * Kept apart from `writer.ts`, as `off-scene-kinds.ts` is, so a reader that
 * only needs to recognise a scenario row (the Atlas's mention scan and prompt
 * section, a researched custom-tool consult's conversation view) can ask
 * without importing the writer and everything it pulls in.
 */

/** The scenario the Host sets when a chat opens. */
export const HOST_KIND_SCENARIO = 'scenario'

/** A revision of the scenario, posted mid-chat. */
export const HOST_KIND_SCENARIO_CHANGE = 'scenario-change'

/** The Host rows that set or revise the scenario. */
export const HOST_SCENARIO_KINDS: ReadonlySet<string> = new Set([HOST_KIND_SCENARIO, HOST_KIND_SCENARIO_CHANGE])

/** True for a Host row that sets or revises the scenario. */
export function isHostScenarioPost(m: { systemSender?: string | null; systemKind?: string | null }): boolean {
  return m.systemSender === 'host' && !!m.systemKind && HOST_SCENARIO_KINDS.has(m.systemKind)
}
