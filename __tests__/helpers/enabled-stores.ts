/**
 * The two lists of document stores, for a stand-in of `repos.docMountPoints`: the
 * ones that may be read, which a frozen store is among, and the ones that are
 * switched on. A test that has no frozen store gives one finder for both. As in the
 * repository, each list has a second read that also gives `unread`, the ids of the
 * stores whose rows are damaged.
 */
export const enabledStores = <F extends () => Promise<unknown>>(find: F, unread: string[] = []) => ({
  findEnabled: find,
  findEnabledWithUnread: async () => ({ stores: await find(), unread }),
  findReadable: find,
  findReadableWithUnread: async () => ({ stores: await find(), unread }),
});
