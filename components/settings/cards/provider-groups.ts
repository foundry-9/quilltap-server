/**
 * The read-time regrouping behind Providers → *By provider* (D10). It lives in
 * `lib/settings/provider-groups.ts`, shared with the Angular app (5.0 port).
 *
 * @module components/settings/cards/provider-groups
 */

export {
  COURIER_PROVIDER_GROUP,
  PROVIDER_PROFILE_KIND_LABELS,
  PROVIDER_PROFILE_KINDS,
  groupByProvider,
} from '@/lib/settings/provider-groups'
export type { GroupByProviderInput, ProviderGroup, ProviderProfileKind } from '@/lib/settings/provider-groups'
