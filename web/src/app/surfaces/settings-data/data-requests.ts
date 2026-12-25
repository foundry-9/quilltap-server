/// <reference path="../../../../../types/quilltap-bridge.d.ts" />
/**
 * What the backup, restore, export and import dialogs ask of the server. Each
 * is one request, made when a person asks for it and never repeated: none of
 * them goes through the query cache, whose retries and refetches must never
 * reach a restore.
 */

import { errorSentence } from '@/lib/api/contract/errors';
import type { RestoreSummary } from '@/lib/backup/types';
import { triggerDownload, triggerUrlDownload } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import type { ConflictStrategy, ExportEntityType } from '@/lib/export/types';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { AvailableEntity, ImportPreviewUI, ImportResultUI, VaultPreview } from '@/lib/ui/import-export/types';
import type { RestoreMode, RestorePreview } from '@/lib/ui/restore/types';

import { apiFetchBlob } from '../../data/file-download';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

/**
 * Make a backup and hand it to the browser (or the desktop shell) to save.
 * `saved` when there was one to save; `warnings` name what it could not carry.
 */
export async function downloadNewBackup(compact: boolean): Promise<{ saved: boolean; warnings: string[] }> {
  const made = await apiFetch<{ backupId?: string; filename?: string; manifest?: { warnings?: string[] } }>('/api/v1/system/backup', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ compact }),
  });
  if (!made.backupId) return { saved: false, warnings: [] };
  const filename = made.filename || `quilltap-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
  await triggerUrlDownload(`/api/v1/system/backup/${made.backupId}`, filename);
  return { saved: true, warnings: made.manifest?.warnings ?? [] };
}

// ---------------------------------------------------------------------------
// Restore
// ---------------------------------------------------------------------------

/**
 * Send a backup file to the server as it is, and answer the id the server
 * keeps it under. `XMLHttpRequest`, because `fetch` does not say how far an
 * upload has got.
 */
export function uploadBackupFile(file: File, onProgress: (percent: number) => void): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/v1/system/restore?action=upload');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };

    xhr.onload = () => {
      const accepted = xhr.status >= 200 && xhr.status < 300;
      const refusal = accepted ? 'Upload failed' : `Upload failed (${xhr.status})`;
      let answer: { success?: boolean; uploadId?: string } | null;
      try {
        answer = JSON.parse(xhr.responseText);
      } catch {
        reject(new Error(accepted ? 'Invalid response from server' : refusal));
        return;
      }
      if (accepted && answer?.success && answer.uploadId) resolve(answer.uploadId);
      else reject(new Error(errorSentence(answer) ?? refusal));
    };

    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.onabort = () => reject(new Error('Upload cancelled'));

    xhr.send(file);
  });
}

/** What the uploaded backup holds. */
export async function previewUploadedBackup(uploadId: string): Promise<RestorePreview> {
  const { preview } = await apiFetch<{ preview: RestorePreview }>('/api/v1/system/restore?action=preview', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ uploadId }),
  });
  return preview;
}

/**
 * Restore the uploaded backup. `replace` deletes everything the instance holds
 * first; the server refuses it for a backup that is missing parts unless
 * `acceptMissing` says the operator agreed to lose them.
 */
export async function restoreUploadedBackup(
  uploadId: string,
  mode: RestoreMode,
  keepArchiveBundles: boolean,
  acceptMissing: boolean,
): Promise<RestoreSummary> {
  const { summary } = await apiFetch<{ summary: RestoreSummary }>('/api/v1/system/restore', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({
      uploadId,
      mode: mode === 'replace' ? 'replace' : 'new-account',
      keepArchivedCharacterBundles: keepArchiveBundles,
      ...(acceptMissing && { acceptMissingData: true }),
    }),
  });
  return summary;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface ExportEntities {
  entities?: AvailableEntity[];
  memoryCount?: number;
}

/** What there is to export of one kind. */
export function fetchExportEntities(type: ExportEntityType): Promise<ExportEntities> {
  return apiFetch<ExportEntities>(`/api/v1/system/tools?action=export-entities&type=${type}`);
}

/**
 * What the chosen characters' vaults add to the bundle, or null. Advisory: a
 * failure leaves the hint out and never stops the export.
 */
export async function fetchVaultPreview(scope: 'all' | 'selected', selectedIds: readonly string[]): Promise<VaultPreview | null> {
  const params = new URLSearchParams({ action: 'export-preview', type: 'characters', scope });
  if (scope === 'selected') params.set('selectedIds', selectedIds.join(','));
  try {
    const { vaults } = await apiFetch<{ vaults?: VaultPreview | null }>(`/api/v1/system/tools?${params.toString()}`);
    return vaults ?? null;
  } catch (error) {
    // A refusal is silent, as an absent hint is; only a request that never landed is noted.
    if (!(error instanceof ApiFetchError)) {
      console.error('Failed to preview character vaults', { context: 'export-dialog', error: getErrorMessage(error) });
    }
    return null;
  }
}

export interface ExportRequest {
  type: ExportEntityType;
  scope: 'all' | 'selected';
  selectedIds: readonly string[];
  includeMemories: boolean;
}

/** Make a `.qtap` export and hand it to the browser (or the desktop shell) to save. */
export async function downloadExport({ type, scope, selectedIds, includeMemories }: ExportRequest): Promise<void> {
  let bundle: Blob;
  try {
    bundle = await apiFetchBlob('/api/v1/system/tools?action=export', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        type,
        scope,
        selectedIds: scope === 'selected' ? selectedIds : undefined,
        includeMemories,
      }),
    });
  } catch (error) {
    // A refusal whose body was not JSON says nothing a person can use.
    if (error instanceof SyntaxError) throw new Error('Failed to create export', { cause: error });
    throw new Error(apiErrorMessage(error, 'Failed to create export'), { cause: error });
  }
  await triggerDownload(bundle, `quilltap-${type}-${new Date().toISOString().split('T')[0]}.qtap`);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

/** What a `.qtap` file holds, and which of it is here already. The file goes as it is; the server reads it. */
export function previewImportFile(file: File): Promise<ImportPreviewUI> {
  const form = new FormData();
  form.append('file', file);
  return apiFetch<ImportPreviewUI>('/api/v1/system/tools?action=import-preview', { method: 'POST', body: form });
}

export interface ImportChoices {
  selectedIds: Record<string, string[]>;
  conflictStrategy: ConflictStrategy;
  importMemories: boolean;
}

/** Import what was chosen from a `.qtap` file. */
export function importFile(file: File, choices: ImportChoices): Promise<ImportResultUI> {
  const form = new FormData();
  form.append('file', file);
  form.append('options', JSON.stringify(choices));
  return apiFetch<ImportResultUI>('/api/v1/system/tools?action=import-execute', { method: 'POST', body: form });
}
