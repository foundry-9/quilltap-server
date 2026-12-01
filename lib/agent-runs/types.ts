/**
 * Agent runs — what the log of a tool loop with no stream of its own carries.
 *
 * Most tool loops run inside a stream the operator is already watching: a
 * Salon turn, a console, the Scenario Builder. Three do not — a Carina
 * answerer, Brahma consulted inline, and a custom tool's researched consult —
 * and each of those reports to the agent-run registry
 * (`lib/agent-runs/registry.ts`) instead, which the client reads through
 * `GET /api/v1/system/agent-runs`.
 *
 * Client-safe: types and constants only.
 *
 * @module lib/agent-runs/types
 */

/** Which loop a run is. */
export const AGENT_RUN_KINDS = ['carina', 'brahma', 'custom-tool-research'] as const
export type AgentRunKind = (typeof AGENT_RUN_KINDS)[number]

/**
 * The scope of a run that belongs to no chat: a trial on Pascal's Workbench.
 * Every other run is scoped by the id of the chat it was started from.
 */
export const WORKBENCH_AGENT_RUN_SCOPE = 'workbench'

/** One tool call of a run, cut down to what a log line needs. */
export interface AgentRunToolCallView {
  name: string
  /** The call's arguments, each flattened to a short scalar. */
  arguments: Record<string, string | number | boolean>
  /** True until the call's result arrives. */
  pending: boolean
  success?: boolean
  /** The failure, in words, when the call failed. */
  error?: string
}

/** A run under way, as the log shows it. */
export interface AgentRunView {
  id: string
  /** A chat id, or {@link WORKBENCH_AGENT_RUN_SCOPE}. */
  scope: string
  kind: AgentRunKind
  /** Who is at work: the answerer's name, "Brahma", or "Pascal". */
  actor: string
  /** What the work is for — a custom tool's title — or null. */
  subject: string | null
  /** Server clock, ms. Ordering only. */
  startedAt: number
  toolCalls: AgentRunToolCallView[]
  /** The current model call's reasoning so far — DISPLAY ONLY. */
  reasoning: string
}

/** What `GET /api/v1/system/agent-runs?scope=…` answers with. */
export interface AgentRunsResponse {
  runs: AgentRunView[]
}
