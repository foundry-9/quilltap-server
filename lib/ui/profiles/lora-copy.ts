/**
 * What the LoRA list says: which sources a model takes, why a HuggingFace
 * lookup failed, and what a repository says it is. Pure.
 *
 * @module lib/ui/profiles/lora-copy
 */

import type { ImageLoraSupport } from '@quilltap/plugin-sdk'
import type { HuggingFaceLookupResult } from '@/lib/image-gen/huggingface-lookup.types'

/** Which kinds of source the model takes, as a sentence. */
export function sourceHint(support: ImageLoraSupport): string {
  const kinds = support.sourceKinds
  const parts: string[] = []
  if (kinds.includes('url')) parts.push('a .safetensors URL')
  if (kinds.includes('hf-repo')) parts.push('a HuggingFace owner/model-name')
  if (kinds.includes('provider-id')) parts.push("an identifier from the provider's own catalogue")
  if (parts.length === 0) return 'Whatever identifier this provider accepts.'
  if (parts.length === 1) return `${parts[0][0].toUpperCase()}${parts[0].slice(1)}.`
  return `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}.`
}

/** The Source field's example, showing only what the model takes. */
export function sourcePlaceholder(support: ImageLoraSupport): string {
  const examples: string[] = []
  if (support.sourceKinds.includes('hf-repo')) examples.push('owner/model-name')
  if (support.sourceKinds.includes('url')) examples.push('https://…/weights.safetensors')
  return examples.join(' or ')
}

/** What went wrong, in terms the reader can act on. */
export function failureCopy(result: Extract<HuggingFaceLookupResult, { ok: false }>): string {
  switch (result.reason) {
    case 'not-a-repo-id':
      return 'That source carries no HuggingFace address, so there is no registry to consult. Weights hosted elsewhere must be taken on trust.'
    case 'missing-or-private':
      return 'HuggingFace declines to confirm this one. Either no such repository exists, or it is private and you are not on the list — the registry answers both cases identically, and does so on purpose. Check the spelling first; if it is a private or gated repository, a HuggingFace token will settle the question.'
    case 'not-found':
      return 'No such repository. Your token was accepted, so this is a genuine absence rather than a door held shut.'
    case 'rate-limited':
      return 'HuggingFace begs a moment’s patience — too many enquiries too quickly. Try again shortly.'
    case 'timeout':
      return 'HuggingFace did not answer within ten seconds. The registry may be having a trying afternoon.'
    case 'network':
      return 'HuggingFace could not be reached at all. Check that this machine can see the outside world.'
    default:
      return 'HuggingFace answered, but not in any language this establishment recognises.'
  }
}

/** How the repository describes its own nature. */
export function kindCopy(facts: Extract<HuggingFaceLookupResult, { ok: true }>['facts']): string {
  if (facts.isLora) return 'Tagged a LoRA adapter.'
  if (facts.isAdapter) return 'Tagged an adapter, though not specifically a LoRA.'
  return 'Not tagged as an adapter at all — this may be a full checkpoint rather than something to layer on top of one.'
}
