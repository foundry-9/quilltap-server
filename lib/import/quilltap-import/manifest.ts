/**
 * The check every import makes before it reads anything else of a document:
 * does it say it is a Quilltap export, in a version this build reads?
 *
 * Called by `previewImport` and `executeImport` themselves, so every way in has
 * it: the two tools actions, the start-up seed, the built-in reset and the
 * waking of an archived character.
 *
 * @module import/quilltap-import/manifest
 */

import { DomainError } from '@/lib/domain-error';
import type { QuilltapExport } from '@/lib/export/types';
import { logger } from '@/lib/logger';

const moduleLogger = logger.child({ module: 'import:manifest' });

/** The document is not a Quilltap export this build reads. Nothing was imported. */
export class ExportManifestError extends DomainError {
  constructor() {
    super('Invalid export file format. Expected quilltap-export v1.0 format.', { status: 400, code: null });
    this.name = 'ExportManifestError';
  }
}

/** @throws ExportManifestError when `data` does not carry the manifest of a `quilltap-export` 1.0 */
export function assertExportManifest(data: unknown): asserts data is QuilltapExport {
  const manifest = (data as { manifest?: unknown } | null | undefined)?.manifest as
    | { format?: unknown; version?: unknown; exportType?: unknown }
    | null
    | undefined;
  if (manifest?.format !== 'quilltap-export' || manifest.version !== '1.0') {
    moduleLogger.warn('Not an export this build can import', {
      hasManifest: manifest != null,
      format: String(manifest?.format).slice(0, 60),
      version: String(manifest?.version).slice(0, 60),
    });
    throw new ExportManifestError();
  }
  moduleLogger.debug('Export manifest accepted', { exportType: manifest.exportType });
}
