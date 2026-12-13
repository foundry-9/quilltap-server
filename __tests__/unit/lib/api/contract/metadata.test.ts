/**
 * Every operation in the registry carries its metadata, and `agentOnly` marks
 * exactly the actions kept for scripts and agents.
 *
 * `tsc` already refuses an operation without `summary` or `effect`; this holds
 * what the types cannot: a summary is one non-empty line, every resource has a
 * summary, and the agent-only set is the one the contract names (§4 of
 * docs/developer/features/complete/refactor-4-17-api-contract.md). `agentOnly` is set by
 * hand and never derived, so a new one is added here in the same change.
 */

import { API, RESOURCES, type ApiPath } from '@/lib/api/contract'
import type { OperationSpec, RouteSpec, VerbSpec } from '@/lib/api/contract/define'

const AGENT_ONLY = [
  'GET /api/v1/characters/[id]?action=default-partner',
  'GET /api/v1/chats/[id]?action=get-avatars',
  'GET /api/v1/embedding-profiles?action=fetch-models',
  'GET /api/v1/embedding-profiles?action=list-models',
  'GET /api/v1/embedding-profiles?action=list-providers',
  'GET /api/v1/image-profiles?action=list-models',
  'GET /api/v1/image-profiles?action=list-providers',
  // The pickers moved to Library views (refactor 4.17 Phase 9); the list stays for scripts.
  'GET /api/v1/images',
  'GET /api/v1/projects/[id]?action=list-characters',
  'POST /api/v1/characters?action=quick-create',
  'POST /api/v1/chats/[id]?action=reclassify-danger',
  'POST /api/v1/connection-profiles?action=test-connection',
  'POST /api/v1/connection-profiles?action=test-message',
  'POST /api/v1/embedding-profiles?action=test',
  'POST /api/v1/image-profiles?action=validate-key',
  'POST /api/v1/projects/[id]?action=add-chat',
  'POST /api/v1/projects/[id]?action=add-file',
  'POST /api/v1/settings/text-replacements?action=bulk-replace',
  'POST /api/v1/themes?action=install-from-url',
]

function operations(): Array<{ label: string; op: OperationSpec }> {
  const out: Array<{ label: string; op: OperationSpec }> = []
  for (const path of Object.keys(API) as ApiPath[]) {
    for (const [verb, spec] of Object.entries(API[path] as RouteSpec) as Array<[string, VerbSpec]>) {
      if (spec.default) out.push({ label: `${verb} ${path}`, op: spec.default })
      for (const [action, op] of Object.entries(spec.actions ?? {})) out.push({ label: `${verb} ${path}?action=${action}`, op })
    }
  }
  return out
}

describe('registry metadata', () => {
  const ops = operations()

  it('every resource has a one-line summary', () => {
    const bad = RESOURCES.filter((r) => !r.summary.trim() || r.summary.includes('\n')).map((r) => r.name)
    expect(bad).toEqual([])
  })

  it('every operation has a one-line summary and an effect', () => {
    const bad = ops
      .filter(({ op }) => !op.summary.trim() || op.summary.includes('\n') || !['read', 'write', 'destructive'].includes(op.effect))
      .map(({ label }) => label)
    expect(bad).toEqual([])
  })

  it('agentOnly marks exactly the actions kept for scripts and agents', () => {
    expect(ops.filter(({ op }) => op.agentOnly).map(({ label }) => label).sort()).toEqual([...AGENT_ONLY].sort())
  })

  it('returns is only ever sse or bytes when written', () => {
    const bad = ops.filter(({ op }) => op.returns !== undefined && op.returns !== 'sse' && op.returns !== 'bytes').map(({ label }) => label)
    expect(bad).toEqual([])
  })
})
