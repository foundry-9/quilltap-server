/**
 * The attention strip's rules (`lib/settings/attention.ts`), shared by both
 * UIs. The chips themselves are pinned through React in
 * `__tests__/unit/components/settings/AttentionStrip.test.tsx`.
 */

import { DEFAULT_CONCIERGE_SETTINGS } from '@/lib/schemas/settings.types'
import { CONCIERGE_ON_DUTY_BY_DEFAULT, attentionChipHref, attentionChips, type AttentionInput } from '@/lib/settings/attention'

const QUIET: AttentionInput = {
  settings: {},
  apiKeys: [],
  providers: [],
  connectionProfiles: [],
  imageProfiles: [],
  embeddingProfiles: [],
  backfill: undefined,
  tasks: undefined,
  plugins: undefined,
}
const ids = (input: Partial<AttentionInput>) => attentionChips({ ...QUIET, ...input }).map((chip) => chip.id)

it("states the schema's own default for the Concierge", () => {
  expect(CONCIERGE_ON_DUTY_BY_DEFAULT).toBe(DEFAULT_CONCIERGE_SETTINGS.enabled)
})

it('lights the Concierge only when he is switched off, never for a setting unstored or unread', () => {
  expect(ids({ settings: { conciergeSettings: { enabled: false } } })).toEqual(['concierge-off-duty'])
  expect(ids({ settings: { conciergeSettings: { enabled: true } } })).toEqual([])
  expect(ids({ settings: { conciergeSettings: null } })).toEqual([])
  expect(ids({ settings: {} })).toEqual([])
  expect(ids({ settings: null })).toEqual([])
})

it("a missing key's chip leads to its provider only when one provider is troubled", () => {
  const profile = (id: string, provider: string) => ({ id, name: id, provider, apiKeyId: 'gone' })
  const href = (...providers: string[]) =>
    attentionChipHref(attentionChips({ ...QUIET, imageProfiles: providers.map((p, i) => profile(String(i), p)) })[0])
  expect(href('Z.AI & CO')).toBe('/settings?section=providers&provider=Z.AI%20%26%20CO')
  expect(href('OPENAI', 'MISTRAL')).toBe('/settings?section=providers')
})
