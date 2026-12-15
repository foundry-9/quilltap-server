/**
 * Projects Repository
 *
 * Backend-agnostic repository for Project entities.
 * Works with SQLite through the database abstraction layer.
 *
 * As of the project-store cutover (`cutover-projects-to-store-v1`), a project's
 * substantive content lives in its official document store, not in `projects`
 * columns. The shared {@link AbstractStoreBackedRepository} is the chokepoint
 * that hides that split (overlay on read, route-and-strip on write,
 * provision-on-create). This subclass adds only the character-roster reads
 * and the create-time roster defaults.
 *
 * `userId` is gone — projects are global to the instance (single-user-per-instance).
 */

import {
  Project,
  ProjectSchema,
  PROJECT_STORE_MANAGED_FIELDS,
  DEFAULT_ALLOW_ANY_CHARACTER,
} from '@/lib/schemas/types';
import {
  AbstractStoreBackedRepository,
  StoreOverlayBinding,
} from './store-backed.repository';
import {
  applyProjectStoreOverlay,
  applyProjectStoreOverlayOne,
} from '@/lib/projects/project-store/read-overlay';
import {
  applyProjectStoreWriteOverlay,
  writeProjectStoreManagedFields,
} from '@/lib/projects/project-store/write-overlay';
import { sanitizeGlyphSvgForWrite } from '@/lib/glyph/write';
import { ensureOwnerOfficialStore } from '@/lib/mount-index/ensure-owner-store';

/**
 * Projects Repository
 * Implements CRUD operations for projects with document-store-backed content
 * and character roster management.
 */
export class ProjectsRepository extends AbstractStoreBackedRepository<Project> {
  constructor() {
    super('projects', ProjectSchema);
  }

  protected readonly store: StoreOverlayBinding<Project> = {
    managedFields: PROJECT_STORE_MANAGED_FIELDS,
    entityLabel: 'Project',
    idLogKey: 'projectId',
    applyOverlay: applyProjectStoreOverlay,
    applyOverlayOne: applyProjectStoreOverlayOne,
    applyWriteOverlay: applyProjectStoreWriteOverlay,
    writeManagedFields: writeProjectStoreManagedFields,
    ensureOfficialStore: (project) => ensureOwnerOfficialStore('project', project.id, project.name),
  };

  /** Seed the roster defaults a fresh project needs before its row is written. */
  protected prepareCreateData(
    data: Omit<Project, 'id' | 'createdAt' | 'updatedAt'>,
  ): Omit<Project, 'id' | 'createdAt' | 'updatedAt'> {
    return {
      ...data,
      allowAnyCharacter: data.allowAnyCharacter ?? DEFAULT_ALLOW_ANY_CHARACTER,
      characterRoster: data.characterRoster ?? [],
    };
  }

  /** The project's glyph SVG is cleaned on every create and update (a 400 when it will not do). */
  protected cleanWrite<T extends Partial<Project>>(data: T, id: string | null): T {
    if (data.iconSvg === undefined) return data;
    return { ...data, iconSvg: sanitizeGlyphSvgForWrite(data.iconSvg, { surface: 'project', id }) };
  }

  // ==========================================================================
  // CHARACTER ROSTER OPERATIONS
  //
  // `characterRoster` / `allowAnyCharacter` now live in `properties.json`. The
  // readers below work on the hydrated project (overlay); the roster itself is
  // changed through `update()`, which routes the change to the store.
  // `findByCharacterId` can no longer filter in SQL.
  // ==========================================================================

  /**
   * Find projects containing a specific character in their roster.
   *
   * `characterRoster` lives in the store now, so this lists all hydrated
   * projects and filters in memory. Project counts are small.
   * @param characterId The character ID
   * @returns Promise<Project[]> Array of projects with this character
   */
  async findByCharacterId(characterId: string): Promise<Project[]> {
    return this.safeQuery(
      async () => {
        const all = await this.findAll();
        const matched = all.filter((p) => p.characterRoster.includes(characterId));
        return matched;
      },
      'Error finding projects by character ID',
      { characterId },
      []
    );
  }

  /**
   * The roster policy: may this character use their tools on the project's
   * files and shared wardrobe? (`allowAnyCharacter`, or on the roster.) It does
   * not govern who may chat in the project. Call sites go through
   * `projectRosterAdmits` in `lib/projects/roster-access.ts`.
   * @param projectId The project ID
   * @param characterId The character ID
   * @returns Promise<boolean> True if the roster admits the character
   */
  async canCharacterParticipate(projectId: string, characterId: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const project = await this.findById(projectId);
        if (!project) {
          return false;
        }

        // If allowAnyCharacter is true, any character can participate
        if (project.allowAnyCharacter) {
          return true;
        }

        // Otherwise, check if character is in the roster
        return project.characterRoster.includes(characterId);
      },
      'Error checking character participation',
      { projectId, characterId },
      false
    );
  }
}
