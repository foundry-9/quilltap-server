/**
 * Import preview: count what each entity type would import and flag conflicts
 * (by id, with a cross-instance name-match fallback for characters) without
 * writing anything.
 *
 * @module import/quilltap-import/preview
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import type { QuilltapExport, ExportedCharacter } from '@/lib/export/types';
import { getExportData, type ImportPreview, type ImportPreviewEntity } from './types';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { assertExportManifest } from './manifest';
import { readTagsHere } from '@/lib/backup/arrival/tags';
import type { Tag } from '@/lib/schemas/types';
import { isHostPathStore } from './import-document-stores';
import { planInstanceSettingImport, type MissingInstanceSettingReference } from './instance-setting-plan';
import { createInstanceSettingNameIndex } from '@/lib/export/instance-setting-names';

const moduleLogger = logger.child({ module: 'import:quilltap-import-service' });

const REFERENCE_NOUN: Record<MissingInstanceSettingReference['kind'], string> = {
  connectionProfile: 'connection profile',
  imageProfile: 'image profile',
  roleplayTemplate: 'roleplay template',
  tag: 'tag',
  character: 'character',
};

/** The preview's note on choices an instance setting will lose, or undefined when it loses none. */
function describeMissingReferences(missing: MissingInstanceSettingReference[]): string | undefined {
  if (missing.length === 0) return undefined;
  const named = missing.map((ref) =>
    ref.name !== undefined ? `the ${REFERENCE_NOUN[ref.kind]} “${ref.name}”` : `a ${REFERENCE_NOUN[ref.kind]} of no known name`
  );
  const one = missing.length === 1;
  return (
    `Calls for ${named.join(', ')}, not to be found in this establishment; ` +
    `${one ? 'that choice reverts to its default' : 'those choices revert to their defaults'}. ` +
    `Do import the profiles, templates and tags first, should you wish ${one ? 'it' : 'them'} kept.`
  );
}

/**
 * Previews what will be imported without actually importing.
 *
 * Runs under {@link withStrictRepositoryFailures}: the whole preview is a
 * report on what the destination already holds, so a read that fails must
 * surface as a failure rather than as "no conflict" — a preview that
 * under-reports collisions is what talks the user into the strategy that
 * duplicates their data (Bug 79).
 *
 * @throws ExportManifestError when the document is not an export this build reads
 */
export async function previewImport(
  exportData: QuilltapExport
): Promise<ImportPreview> {
  assertExportManifest(exportData);
  return withStrictRepositoryFailures(() => previewImportStrict(exportData));
}

async function previewImportStrict(
  exportData: QuilltapExport
): Promise<ImportPreview> {
  moduleLogger.info('Starting import preview');

  const repos = getRepositories();
  const conflictCounts: Record<string, number> = {};

  // Helper to check existence
  const checkExists = async <T extends { id: string }>(
    items: T[] | undefined,
    finder: (id: string) => Promise<T | null>,
    entityType: string
  ): Promise<ImportPreviewEntity[]> => {
    if (!items) return [];

    const results: ImportPreviewEntity[] = [];
    let conflicts = 0;

    for (const item of items) {
      const existing = await finder(item.id);
      const exists = !!existing;
      if (exists) conflicts++;

      results.push({
        id: item.id,
        name: ('name' in item ? item.name : 'title' in item ? (item as any).title : 'Unknown') as string,
        exists,
      });
    }

    if (conflicts > 0) {
      conflictCounts[entityType] = conflicts;
    }

    return results;
  };

  const data = getExportData(exportData);

  // Check characters with name-based fallback for cross-instance imports
  const checkCharacterExists = async (
    items: ExportedCharacter[] | undefined
  ): Promise<ImportPreviewEntity[]> => {
    if (!items) return [];

    const results: ImportPreviewEntity[] = [];
    let conflicts = 0;

    // Pre-fetch all existing characters for name matching. The rows, here and
    // below: whether something is here does not depend on its store.
    const existingCharacters = await repos.characters.findAllRaw();
    const existingByName = new Map<string, { id: string }>();
    for (const char of existingCharacters) {
      existingByName.set(char.name.toLowerCase(), char);
    }

    for (const item of items) {
      // First check by ID (same instance re-import)
      const existingById = await repos.characters.findByIdRaw(item.id);
      if (existingById) {
        conflicts++;
        results.push({ id: item.id, name: item.name, exists: true });
        continue;
      }

      // Fallback: check by name (cross-instance import)
      const existingByNameMatch = existingByName.get(item.name.toLowerCase());
      if (existingByNameMatch) {
        conflicts++;
        results.push({
          id: item.id,
          name: item.name,
          exists: true,
          matchedExistingId: existingByNameMatch.id,
        });
        continue;
      }

      results.push({ id: item.id, name: item.name, exists: false });
    }

    if (conflicts > 0) {
      conflictCounts.characters = conflicts;
    }

    return results;
  };

  // A tag is here by its id or its name, as the import finds it
  const checkTagExists = async (items: Tag[] | undefined): Promise<ImportPreviewEntity[]> => {
    if (!items || items.length === 0) return [];
    const here = await readTagsHere(repos.tags);
    const results = items.map((item): ImportPreviewEntity => {
      const existing = here.find(item);
      return {
        id: item.id,
        name: item.name,
        exists: existing !== null,
        ...(existing && existing.id !== item.id && { matchedExistingId: existing.id }),
      };
    });
    const conflicts = results.filter(({ exists }) => exists).length;
    if (conflicts > 0) conflictCounts.tags = conflicts;
    return results;
  };

  // Preview all entity types
  const [characters, chats, tags, connectionProfiles, imageProfiles, embeddingProfiles, roleplayTemplates, projects, groups] =
    await Promise.all([
      checkCharacterExists(data.characters),
      checkExists(
        data.chats,
        (id) => repos.chats.findById(id),
        'chats'
      ),
      checkTagExists(data.tags),
      checkExists(
        data.connectionProfiles,
        (id) => repos.connections.findById(id),
        'connectionProfiles'
      ),
      checkExists(
        data.imageProfiles,
        (id) => repos.imageProfiles.findById(id),
        'imageProfiles'
      ),
      checkExists(
        data.embeddingProfiles,
        (id) => repos.embeddingProfiles.findById(id),
        'embeddingProfiles'
      ),
      checkExists(
        data.roleplayTemplates,
        (id) => {
          const globalRepos = getRepositories();
          return globalRepos.roleplayTemplates.findById(id);
        },
        'roleplayTemplates'
      ),
      checkExists(
        data.projects,
        (id) => repos.projects.findByIdRaw(id),
        'projects'
      ),
      checkExists(
        data.groups,
        (id) => repos.groups.findByIdRaw(id),
        'groups'
      ),
    ]);

  // Document stores and the configuration-shaped types. Each is previewed
  // against its own natural key rather than an id, because that is what the
  // corresponding importer dedupes on.
  const globalRepos = getRepositories();

  const documentStores: ImportPreviewEntity[] = [];
  for (const mp of data.mountPoints ?? []) {
    const exists = !!(await globalRepos.docMountPoints.findById(mp.id));
    if (exists) conflictCounts.documentStores = (conflictCounts.documentStores ?? 0) + 1;
    if (isHostPathStore(mp)) {
      moduleLogger.debug('Preview: host-path document store in archive', {
        mountPointId: mp.id,
        mountType: mp.mountType,
        basePath: mp.basePath,
      });
      documentStores.push({
        id: mp.id,
        name: mp.name,
        exists,
        basePath: mp.basePath ?? '',
        detail: exists
          ? `${mp.mountType} store — the existing store keeps its own folder`
          : `${mp.mountType} store — arrives frozen, its folder unopened`,
      });
    } else {
      documentStores.push({ id: mp.id, name: mp.name, exists });
    }
  }

  // Stored files: a 4.18 bundle's `library_file` records (named by link id;
  // one exists when that link is here), then an older bundle's `file` records
  // (named by a retired `files` row id: never here since refactor 4.17
  // Phase 11, so each is written afresh).
  const files: ImportPreviewEntity[] = [];
  for (const file of data.libraryFiles ?? []) {
    const exists = !!(await globalRepos.docMountFileLinks.findById(file.id));
    if (exists) conflictCounts.files = (conflictCounts.files ?? 0) + 1;
    files.push({
      id: file.id,
      name: file.originalFileName || file.fileName,
      exists,
      ...(file._bytesMissing && { detail: 'contents missing — will be skipped' }),
    });
  }
  for (const file of data.files ?? []) {
    files.push({
      id: file.id,
      name: file.originalFilename,
      exists: false,
      ...(file._bytesMissing && { detail: 'contents missing — will be skipped' }),
    });
  }

  const promptTemplates: ImportPreviewEntity[] = [];
  for (const template of data.promptTemplates ?? []) {
    const existing = await globalRepos.promptTemplates.findUserCreatedByName(template.name);
    if (existing) conflictCounts.promptTemplates = (conflictCounts.promptTemplates ?? 0) + 1;
    promptTemplates.push({
      id: template.id,
      name: template.name,
      exists: !!existing,
      ...(existing && { matchedExistingId: existing.id }),
    });
  }

  const providerModels: ImportPreviewEntity[] = (data.providerModels ?? []).map((model) => ({
    id: model.id,
    name: `${model.provider} / ${model.modelId}`,
    // Always an upsert by (provider, modelId), so "exists" would be noise.
    exists: false,
  }));

  const pluginConfigs: ImportPreviewEntity[] = [];
  for (const config of data.pluginConfigs ?? []) {
    const existing = await globalRepos.pluginConfigs.findByPlugin(config.pluginName);
    if (existing) conflictCounts.pluginConfigs = (conflictCounts.pluginConfigs ?? 0) + 1;
    // Secrets are stripped at export time; tell the user exactly what they
    // will have to type back in rather than letting them discover it later.
    const redacted = config._redactedKeys ?? [];
    pluginConfigs.push({
      id: config.id,
      name: config.pluginName,
      exists: !!existing,
      ...(redacted.length > 0 && {
        detail: redacted.includes('*')
          ? 'all settings withheld — re-enter them here'
          : `secrets withheld: ${redacted.join(', ')}`,
      }),
    });
  }

  // Each setting is previewed by the plan the import writes by: one that does
  // not move between instances is left off the list (the import skips it),
  // and a value that will be refused or a choice that will be cleared says so.
  // Instance settings always overwrite — that's the point of the type.
  const instanceSettings: ImportPreviewEntity[] = [];
  if (data.instanceSettings && data.instanceSettings.length > 0) {
    const names = createInstanceSettingNameIndex();
    for (const setting of data.instanceSettings) {
      const plan = await planInstanceSettingImport(setting, names);
      if (plan.action === 'skip') continue;
      const detail = plan.action === 'invalid'
        ? 'Arrived in a shape this establishment cannot accept, and will be politely passed over.'
        : describeMissingReferences(plan.missing);
      instanceSettings.push({
        id: setting.key,
        name: setting.key,
        exists: false,
        ...(detail && { detail }),
      });
    }
    moduleLogger.debug('Previewed instance settings', {
      archived: data.instanceSettings.length,
      listed: instanceSettings.length,
    });
  }

  const preview: ImportPreview = {
    manifest: exportData.manifest,
    entities: {
      ...(documentStores.length > 0 && { documentStores }),
      ...(files.length > 0 && { files }),
      ...(promptTemplates.length > 0 && { promptTemplates }),
      ...(providerModels.length > 0 && { providerModels }),
      ...(pluginConfigs.length > 0 && { pluginConfigs }),
      ...(instanceSettings.length > 0 && { instanceSettings }),
      ...(characters.length > 0 && { characters }),
      ...(chats.length > 0 && { chats }),
      ...(tags.length > 0 && { tags }),
      ...(connectionProfiles.length > 0 && { connectionProfiles }),
      ...(imageProfiles.length > 0 && { imageProfiles }),
      ...(embeddingProfiles.length > 0 && { embeddingProfiles }),
      ...(roleplayTemplates.length > 0 && { roleplayTemplates }),
      ...(projects.length > 0 && { projects }),
      ...(groups.length > 0 && { groups }),
      ...(data.memories && {
        memories: { count: data.memories.length },
      }),
    },
    conflictCounts,
  };

  moduleLogger.info('Import preview completed', {
    conflicts: Object.keys(conflictCounts).length,
  });

  return preview;
}
