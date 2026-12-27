/**
 * What the LoRA list says about sources, failed lookups and repositories.
 */

import { failureCopy, kindCopy, sourceHint, sourcePlaceholder } from '@/lib/ui/profiles/lora-copy'

const hint = (...sourceKinds: string[]) => sourceHint({ sourceKinds } as never)

describe('sourceHint', () => {
  it('makes a sentence of the kinds a model takes', () => {
    expect(hint('url')).toBe('A .safetensors URL.')
    expect(hint('hf-repo', 'url')).toBe('a .safetensors URL or a HuggingFace owner/model-name.')
    expect(hint('url', 'hf-repo', 'provider-id')).toBe(
      "a .safetensors URL, a HuggingFace owner/model-name or an identifier from the provider's own catalogue.",
    )
    expect(hint('provider-id')).toBe("An identifier from the provider's own catalogue.")
  })

  it('says any identifier will do when none is declared', () => {
    expect(hint()).toBe('Whatever identifier this provider accepts.')
  })
})

describe('sourcePlaceholder', () => {
  it('shows only the kinds a model takes', () => {
    const example = (...sourceKinds: string[]) => sourcePlaceholder({ sourceKinds } as never)
    expect(example('url', 'hf-repo')).toBe('owner/model-name or https://…/weights.safetensors')
    expect(example('url')).toBe('https://…/weights.safetensors')
    expect(example('provider-id')).toBe('')
  })
})

describe('failureCopy', () => {
  it.each([
    ['not-a-repo-id', 'carries no HuggingFace address'],
    ['missing-or-private', 'HuggingFace token will settle'],
    ['not-found', 'No such repository. Your token was accepted'],
    ['rate-limited', 'Try again shortly'],
    ['timeout', 'within ten seconds'],
    ['network', 'could not be reached'],
    ['bad-response', 'not in any language'],
  ])('explains %s', (reason, words) => {
    expect(failureCopy({ ok: false, reason } as never)).toContain(words)
  })
})

describe('kindCopy', () => {
  it('says what a repository is tagged as', () => {
    expect(kindCopy({ isLora: true, isAdapter: true } as never)).toBe('Tagged a LoRA adapter.')
    expect(kindCopy({ isLora: false, isAdapter: true } as never)).toBe('Tagged an adapter, though not specifically a LoRA.')
    expect(kindCopy({ isLora: false, isAdapter: false } as never)).toMatch(/^Not tagged as an adapter/)
  })
})
