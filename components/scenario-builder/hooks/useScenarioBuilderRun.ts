'use client'

/**
 * useScenarioBuilderRun
 *
 * Drives one Scenario Builder run: `useAgentStreamRun` against
 * `/api/v1/scenario-builder?action=build`, whose `agentResult` frame carries
 * the scene as `result.scenario`. `stop()` aborts the fetch — the server sees
 * the closed request and ends the loop.
 */

import { useAgentStreamRun, type AgentStreamPhase } from '@/components/agent-stream/useAgentStreamRun'
import type { ScenarioBuildRequestInput } from '@/lib/scenario-builder/request-schema'
import { SCENARIO_BUILDER_MESSAGES, readScene } from '@/lib/ui/scenario/scenario-builder'

export type ScenarioBuilderPhase = AgentStreamPhase

export function useScenarioBuilderRun() {
  const { result, ...rest } = useAgentStreamRun<ScenarioBuildRequestInput, string>({
    url: '/api/v1/scenario-builder?action=build',
    readDone: readScene,
    messages: SCENARIO_BUILDER_MESSAGES,
  })
  return { ...rest, scenario: result }
}
