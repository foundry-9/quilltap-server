/**
 * Group Document Mount Links Repository
 *
 * GroupDocMountLink is a join table linking groups to their *additional
 * linked* mount points (the official store is recorded on the group row as
 * officialMountPointId, not here). The groupId references a group in the main
 * database; the link itself lives in the mount index DB. Linking, unlinking
 * and the finders are inherited from {@link OwnerDocMountLinksRepository}.
 *
 * A deleted store's links leave in the store cascade
 * (`lib/mount-index/delete-store-cascade.ts`), inside its one transaction.
 */

import { GroupDocMountLink } from '@/lib/schemas/mount-index.types';
import { OwnerDocMountLinksRepository } from './owner-doc-mount-links.repository';
import { groupDocMountLinks } from '../tables/mount-index';

export class GroupDocMountLinksRepository extends OwnerDocMountLinksRepository<GroupDocMountLink> {
  constructor() {
    super(groupDocMountLinks, {
      ownerKey: 'groupId',
      ownerNoun: 'group',
      uniquePairIndex: 'idx_group_doc_mount_links_group_mount',
    });
  }

  /** Find all links for a group. */
  async findByGroupId(groupId: string): Promise<GroupDocMountLink[]> {
    return this.findByOwnerId(groupId);
  }

  /**
   * Delete every link for a group (used when a group is deleted).
   * @returns Number of link rows removed
   */
  async deleteByGroupId(groupId: string): Promise<number> {
    return this.safeQuery(
      () => this.deleteMany(this.ownerFilter(groupId)),
      'Error deleting links by group ID',
      { groupId },
      0
    );
  }
}
