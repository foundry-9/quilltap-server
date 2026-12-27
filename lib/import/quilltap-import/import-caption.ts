/**
 * The caption of a file an import brings, written onto the link that holds it.
 *
 * A caption is the least of what the bundle says of a file: one that cannot be
 * saved is a warning, and never costs the file its meta, its id mapping or the
 * references that name it.
 *
 * @module import/quilltap-import/import-caption
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { writeCaption, type CaptionTarget } from '@/lib/mount-index/link-caption';
import type { RepositoryContainer } from '@/lib/repositories/factory';

const moduleLogger = logger.child({ module: 'import:caption' });

/** Write an imported caption. Never throws; a failure becomes a warning that names the file. */
export async function importCaption(
  target: CaptionTarget,
  file: { name: string; description: string },
  repos: RepositoryContainer,
  warnings: string[],
): Promise<void> {
  try {
    await writeCaption(target, file.description, repos);
    moduleLogger.debug('Imported a caption', { linkId: target.linkId });
  } catch (error) {
    moduleLogger.warn('An imported caption could not be saved; the file is kept without it', {
      linkId: target.linkId, error: getErrorMessage(error),
    });
    warnings.push(`The caption of "${file.name}" could not be saved. The file itself is here.`);
  }
}
