import {
  isHostScenarioPost,
  HOST_KIND_SCENARIO,
  HOST_KIND_SCENARIO_CHANGE,
} from '@/lib/services/host-notifications/scenario-kinds'

describe('isHostScenarioPost', () => {
  it('recognises the Host setting or revising the scenario', () => {
    expect(isHostScenarioPost({ systemSender: 'host', systemKind: HOST_KIND_SCENARIO })).toBe(true)
    expect(isHostScenarioPost({ systemSender: 'host', systemKind: HOST_KIND_SCENARIO_CHANGE })).toBe(true)
  })

  it('rejects other Host kinds and rows without a kind', () => {
    expect(isHostScenarioPost({ systemSender: 'host', systemKind: 'arrival' })).toBe(false)
    expect(isHostScenarioPost({ systemSender: 'host', systemKind: null })).toBe(false)
    expect(isHostScenarioPost({ systemSender: 'host' })).toBe(false)
  })

  it('rejects a scenario kind from any other sender', () => {
    expect(isHostScenarioPost({ systemSender: 'librarian', systemKind: HOST_KIND_SCENARIO })).toBe(false)
    expect(isHostScenarioPost({ systemKind: HOST_KIND_SCENARIO })).toBe(false)
  })
})
