/**
 * The writers' guard with every store switched on, for a unit test whose stand-in
 * repositories have no store rows and whose subject is not the guard:
 *
 *   jest.mock('@/lib/mount-index/store-write-guard', () =>
 *     jest.requireActual('@/__tests__/helpers/stores-switched-on').storesSwitchedOn())
 *
 * That the writers ask, and what becomes of each when the answer is no, is held
 * by `store-write-guard-chokepoint.test.ts` and, against real stores, by the
 * `switched-off-store-*.integration.test.ts` files.
 */
export const storesSwitchedOn = () => ({
  guardStoreWrite: () => undefined,
  guardStoreWriteById: async () => null,
  loadStoreForWrite: async () => null,
  storeTakesWrites: async () => true,
});

/** `@/lib/files/link-store-guard`, the same. */
export const linkStoresSwitchedOn = () => ({
  guardLinkStore: async () => undefined,
  linkStoreTakesWrites: async () => true,
});
