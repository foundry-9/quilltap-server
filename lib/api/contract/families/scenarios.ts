/**
 * Route shape for one scenario file (`…/scenarios/[scenarioPath]` at the
 * project, group and General tiers), built by
 * `lib/mount-index/scenario-item-route-factory.ts`.
 */

export type ScenarioItemRoute = ReturnType<typeof scenarioItemRoute>;

export function scenarioItemRoute() {
  return {
    GET: { default: {} },
    PUT: { default: {} },
    POST: { actions: { rename: {} } },
    DELETE: { default: {} },
  } as const;
}
