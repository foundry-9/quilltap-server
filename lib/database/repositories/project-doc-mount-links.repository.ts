/**
 * Project Document Mount Links Repository
 *
 * ProjectDocMountLink is a join table linking projects to mount points. The
 * projectId references a project in the main database; the link itself lives
 * in the mount index DB. Everything but the owner-axis finder's name is
 * inherited from {@link OwnerDocMountLinksRepository}.
 */

import { ProjectDocMountLink } from '@/lib/schemas/mount-index.types';
import { OwnerDocMountLinksRepository } from './owner-doc-mount-links.repository';
import { projectDocMountLinks } from '../tables/mount-index';

export class ProjectDocMountLinksRepository extends OwnerDocMountLinksRepository<ProjectDocMountLink> {
  constructor() {
    super(projectDocMountLinks, {
      ownerKey: 'projectId',
      ownerNoun: 'project',
      uniquePairIndex: 'idx_project_doc_mount_links_proj_mp',
    });
  }

  /** Find all links for a project. */
  async findByProjectId(projectId: string): Promise<ProjectDocMountLink[]> {
    return this.findByOwnerId(projectId);
  }
}
