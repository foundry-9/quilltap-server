/**
 * The Angular page's content security policy (server/http/security-headers.ts;
 * 5.0 port, spec 2 §5.2): pinned, and never looser than the React page's on
 * any directive.
 */

import { ANGULAR_PAGE_CONTENT_SECURITY_POLICY, PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/security-headers'

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(';').map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/)
      return [name, sources] as const
    }),
  )
}

describe('ANGULAR_PAGE_CONTENT_SECURITY_POLICY', () => {
  const angular = directives(ANGULAR_PAGE_CONTENT_SECURITY_POLICY)
  const react = directives(PAGE_CONTENT_SECURITY_POLICY)

  it('is exactly this', () => {
    expect(ANGULAR_PAGE_CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self' https://api.openai.com https://api.anthropic.com https://openrouter.ai; frame-src 'self'; frame-ancestors 'self'",
    )
  })

  it('allows no script evaluation and no inline script', () => {
    expect(angular.get('script-src')).not.toContain("'unsafe-eval'")
    expect(angular.get('script-src')).not.toContain("'unsafe-inline'")
  })

  it('has every directive the React policy has, and no other', () => {
    expect([...angular.keys()].sort()).toEqual([...react.keys()].sort())
  })

  it('allows nothing on any directive that the React policy does not allow', () => {
    for (const [name, sources] of angular) {
      const allowed = new Set(react.get(name))
      // 'unsafe-eval' includes WebAssembly compilation, which is all 'wasm-unsafe-eval' allows.
      if (allowed.has("'unsafe-eval'")) allowed.add("'wasm-unsafe-eval'")
      expect({ directive: name, extra: sources.filter((source) => !allowed.has(source)) }).toEqual({ directive: name, extra: [] })
    }
  })
})
