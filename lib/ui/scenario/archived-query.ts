/**
 * The one place the `includeArchived` query parameter is spelled on the client.
 *
 * Every list-returning scenario request goes through this so the param can't
 * drift from the server's reader in `lib/api/query-params.ts`.
 *
 * @module lib/ui/scenario/archived-query
 */

export function withArchivedParam(url: string, showArchived: boolean): string {
  if (!showArchived) return url
  return `${url}${url.includes('?') ? '&' : '?'}includeArchived=true`
}
