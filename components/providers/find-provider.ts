/**
 * The provider a stored name means, in a list read from `GET /api/v1/providers`:
 * the one registered under that name, else the one that lists it among its
 * `legacyNames` (ignoring case), as the server's provider catalogue resolves
 * it (`GOOGLE_IMAGEN` → Google). Stored rows keep the name they were saved
 * with. Pure and client-safe.
 */
export function findProvider<P extends { name: string; legacyNames?: string[] }>(
  providers: readonly P[],
  name: string,
): P | undefined {
  const exact = providers.find((p) => p.name === name)
  if (exact) return exact
  const folded = name.toUpperCase()
  return providers.find((p) => p.legacyNames?.some((legacy) => legacy.toUpperCase() === folded))
}
