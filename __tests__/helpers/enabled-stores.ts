/**
 * The two reads of the enabled document stores, for a stand-in of
 * `repos.docMountPoints`: as in the repository, both give what the one finds.
 * `unread` are the ids of the stores whose rows are damaged.
 */
export const enabledStores = <F extends () => Promise<unknown>>(findEnabled: F, unread: string[] = []) => ({
  findEnabled,
  findEnabledWithUnread: async () => ({ stores: await findEnabled(), unread }),
});
