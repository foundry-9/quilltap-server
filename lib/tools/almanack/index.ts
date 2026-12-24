/**
 * The Almanack — the report pipeline.
 *
 * An annual compendium of the establishment: what is installed, what is
 * configured, and what has accumulated. Formerly "the capabilities report";
 * renamed in 4.9 when its coverage was brought up to date with the document-
 * store cutovers it had never learned about.
 *
 * The pipeline walks the seven phases of {@link ALMANACK_PHASES} in order.
 * Within a phase the collectors run in parallel; the phases themselves run
 * sequentially so the progress bar can name the one that is actually running.
 * That costs a little wall-clock against a flat `Promise.all` — the price of a
 * truthful phase bar, and cheap for a diagnostic run.
 *
 * Every collector is wrapped in {@link collect}, which swallows and logs
 * failures. A report that refuses to render because one section's query threw
 * is worse than a report with one hollow section — usually the section that
 * matters is the one next to the broken one.
 *
 * @module lib/tools/almanack
 */

import { logger } from '@/lib/logger';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { getErrorMessage } from '@/lib/error-utils';
import {
  createOperationProgressEmitter,
  type OperationProgressEmitter,
} from '@/lib/progress/operation-progress';
import packageJson from '@/package.json';

import { collect } from './db';
import { ALMANACK_PHASES, ALMANACK_PHASE_COUNT, type AlmanackPhaseKey } from './phases';
import {
  collectBackupStatus,
  collectDatabaseSecurity,
  collectMigrationState,
  collectRuntimeEnvironment,
  emptyDatabaseSecurity,
  emptyMigrationState,
} from './phase1-premises';
import { collectServerInfo, emptyServerInfo } from './phase1-server';
import {
  collectApiKeyTypes,
  collectApiKeyUsage,
  collectCheapLLMInfo,
  collectEmbeddingInfo,
  collectEmbeddingProviders,
  collectImagePromptLLMInfo,
  collectImageProviders,
  collectMCPServers,
  collectModels,
  collectPluginInfo,
  collectProviderInfo,
  collectProviderModelCache,
  collectThemeInfo,
  collectWebSearch,
  emptyMCPServers,
  emptyPluginBreakdown,
  emptyThemeInfo,
  emptyWebSearch,
} from './phase2-machinery';
import {
  collectAutonomousRooms,
  collectBackgroundJobs,
  collectCharacterBreakdown,
  collectChatBreakdown,
  collectChatStats,
  collectDatabaseStats,
  collectEmbeddingPipeline,
  collectFeatureConfig,
  collectHistoryRecords,
  collectInstanceSettings,
  collectMemoryBreakdown,
  collectSalonRecords,
  collectStorageStats,
  collectTerminal,
  defaultFeatureConfig,
  defaultInstanceSettings,
  emptyAutonomousRooms,
  emptyBackgroundJobs,
  emptyCharacterBreakdown,
  emptyChatBreakdown,
  emptyChatStats,
  emptyDatabaseStats,
  emptyEmbeddingPipeline,
  emptyHistoryRecords,
  emptyMemoryResult,
  emptySalonRecords,
  emptyStorageStats,
  emptyTerminal,
} from './phase3-ledgers';
import { collectScriptorium, emptyScriptorium } from './phase4-scriptorium';
import { collectContentProblems, emptyContentProblems } from './phase4-content-problems';
import { collectPersonae, emptyPersonae } from './phase5-personae';
import { collectWireRecords, emptyWireRecords } from './phase6-wire-records';
import { renderAlmanackMarkdown } from './render';
import type { AlmanackReportData } from './types';
import { throwIfRunStopped } from '@/lib/process/stoppable-runs';

export { renderAlmanackMarkdown } from './render';
export { ALMANACK_PHASES, ALMANACK_NAME, ALMANACK_TITLE } from './phases';
export type { AlmanackReportData } from './types';

const moduleLogger = logger.child({ module: 'almanack' });

/** Announce entry into a phase on the progress channel (1-based index). */
function announce(progress: OperationProgressEmitter, key: AlmanackPhaseKey): void {
  // Between phases, so a lock never leaves a report bound from empty sections.
  throwIfRunStopped();
  const index = ALMANACK_PHASES.findIndex(p => p.key === key);
  if (index < 0) return;
  progress.phase(key, index + 1, ALMANACK_PHASE_COUNT, ALMANACK_PHASES[index].label);
}

/**
 * Gather the whole report.
 *
 * `progressId` is optional; without one the emitter is entirely inert and the
 * pipeline behaves exactly as it would have before progress existed.
 */
export async function generateAlmanackData(
  userId: string,
  progressId?: string | null,
): Promise<AlmanackReportData> {
  const startedAt = Date.now();
  moduleLogger.info('Starting Almanack generation', { userId, tracked: !!progressId });

  const progress = createOperationProgressEmitter(progressId);

  // --- Phase 1: Taking the measure of the premises ------------------------
  announce(progress, 'premises');
  // `collectRuntimeEnvironment` is synchronous and reads only `os`/`process`,
  // so it needs no fallback shape of its own.
  const runtimeEnvironment = collectRuntimeEnvironment();
  const [server, databaseSecurity, backupStatus, migrationState] = await Promise.all([
    collect('server', emptyServerInfo(), () => collectServerInfo()),
    collect('databaseSecurity', emptyDatabaseSecurity(), () => collectDatabaseSecurity()),
    collect('backupStatus', [], () => collectBackupStatus()),
    collect('migrationState', emptyMigrationState(), () => collectMigrationState()),
  ]);

  // --- Phase 2: Cataloguing the machinery ---------------------------------
  // Model fetching is the slowest collector here when the discovery cache is
  // cold, so the phase deliberately keeps everything parallel inside itself.
  announce(progress, 'machinery');
  const [
    plugins,
    providers,
    modelsByProvider,
    providerModelCache,
    apiKeyUsage,
    cheapLLM,
    imagePromptLLM,
    embeddingProvider,
    imageProviders,
    embeddingProviders,
    webSearch,
    mcpServers,
    themeInfo,
  ] = await Promise.all([
    collect('plugins', emptyPluginBreakdown(), () => collectPluginInfo(userId)),
    collect('providers', [], () => collectProviderInfo()),
    collect('models', [], () => collectModels()),
    collect('providerModelCache', [], () => collectProviderModelCache()),
    collect('apiKeyUsage', [], () => collectApiKeyUsage(userId)),
    collect('cheapLLM', {}, () => collectCheapLLMInfo()),
    collect('imagePromptLLM', {}, () => collectImagePromptLLMInfo()),
    collect('embeddingProvider', {}, () => collectEmbeddingInfo()),
    collect('imageProviders', [], () => collectImageProviders()),
    collect('embeddingProviders', [], () => collectEmbeddingProviders()),
    collect('webSearch', emptyWebSearch(), () => collectWebSearch(userId)),
    collect('mcpServers', emptyMCPServers(), () => collectMCPServers()),
    collect('themeInfo', emptyThemeInfo(), () => collectThemeInfo()),
  ]);

  // --- Phase 3: Auditing the ledgers --------------------------------------
  announce(progress, 'ledgers');
  const [
    databaseStats,
    chatStats,
    chatBreakdown,
    salonRecords,
    historyRecords,
    autonomousRooms,
    memoryResult,
    characterBreakdown,
    featureConfig,
    instanceSettings,
    backgroundJobs,
    embeddingPipeline,
    terminal,
    storageStats,
  ] = await Promise.all([
    collect('databaseStats', emptyDatabaseStats(), () => collectDatabaseStats(userId)),
    collect('chatStats', emptyChatStats(), () => collectChatStats(userId)),
    collect('chatBreakdown', emptyChatBreakdown(), () => collectChatBreakdown(userId)),
    collect('salonRecords', emptySalonRecords(), () => collectSalonRecords()),
    collect('historyRecords', emptyHistoryRecords(), () => collectHistoryRecords()),
    collect('autonomousRooms', emptyAutonomousRooms(), () => collectAutonomousRooms(userId)),
    collect('memoryBreakdown', emptyMemoryResult(), () => collectMemoryBreakdown()),
    collect('characterBreakdown', emptyCharacterBreakdown(), () =>
      collectCharacterBreakdown(userId),
    ),
    collect('featureConfig', defaultFeatureConfig(), () => collectFeatureConfig()),
    collect('instanceSettings', defaultInstanceSettings(), () => collectInstanceSettings(userId)),
    collect('backgroundJobs', emptyBackgroundJobs(), () => collectBackgroundJobs(userId)),
    collect('embeddingPipeline', emptyEmbeddingPipeline(), () => collectEmbeddingPipeline(userId)),
    collect('terminal', emptyTerminal(), () => collectTerminal()),
    collect('storageStats', emptyStorageStats(), () => collectStorageStats(userId)),
  ]);

  // --- Phase 4: Touring the Scriptorium -----------------------------------
  announce(progress, 'scriptorium');
  // The content-problems check reads the same stores, so it rides in this
  // phase, in parallel with the tour.
  const [scriptorium, contentProblems] = await Promise.all([
    collect('scriptorium', emptyScriptorium(), () =>
      collectScriptorium(userId, chatBreakdown.chatsWithNonEmptyState),
    ),
    collect('contentProblems', emptyContentProblems(), () => collectContentProblems(userId)),
  ]);

  // --- Phase 5: Assembling the dramatis personae --------------------------
  announce(progress, 'personae');
  const personae = await collect('personae', emptyPersonae(), () =>
    collectPersonae(userId, memoryResult.byCharacter),
  );

  // --- Phase 6: Reading the wire records ----------------------------------
  announce(progress, 'wire-records');
  const wireRecords = await collect('wireRecords', emptyWireRecords(), () =>
    collectWireRecords(userId),
  );

  const data: AlmanackReportData = {
    version: packageJson.version,
    nodeEnv: process.env.NODE_ENV || 'development',
    generatedAt: new Date().toISOString(),

    runtimeEnvironment,
    server,
    databaseSecurity,
    backupStatus,
    migrationState,

    plugins,
    apiKeyTypes: collectApiKeyTypes(),
    providers,
    modelsByProvider,
    providerModelCache,
    apiKeyUsage,
    cheapLLM,
    imagePromptLLM,
    embeddingProvider,
    imageProviders,
    embeddingProviders,
    webSearch,
    mcpServers,
    themeInfo,

    databaseStats,
    chatStats,
    chatBreakdown,
    salonRecords,
    historyRecords,
    autonomousRooms,
    memoryBreakdown: memoryResult.breakdown,
    characterBreakdown,
    featureConfig,
    instanceSettings,
    backgroundJobs,
    embeddingPipeline,
    terminal,
    storageStats,

    scriptorium,
    contentProblems,

    personae,

    wireRecords,
  };

  moduleLogger.info('Almanack generation complete', {
    userId,
    durationMs: Date.now() - startedAt,
  });
  return data;
}

/**
 * Generate, render and file an Almanack.
 *
 * Returns what `persist` returns as `reportId`: the report's link id (refactor
 * 4.17 Phase 8 part 2). That is deliberate and load-bearing: list/get/delete
 * all key off it, and the pre-4.9 code minted a throwaway UUID here instead,
 * so the dialog opened straight after generating handed a stranger's id to
 * the download link and 404'd.
 */
export async function generateAndSaveAlmanack(
  userId: string,
  options: {
    progressId?: string | null;
    /** Records the filed report and returns its id (the route answers its link id). */
    persist: (input: {
      filename: string;
      storageKey: string;
      /** The store link the report was written to: the report's identity. */
      mountLinkId: string;
      size: number;
      content: string;
    }) => Promise<string>;
  },
): Promise<{
  reportId: string;
  filename: string;
  storageKey: string;
  size: number;
  content: string;
}> {
  const progress = createOperationProgressEmitter(options.progressId);

  try {
    const data = await generateAlmanackData(userId, options.progressId);

    // --- Phase 7: Binding the volume --------------------------------------
    announce(progress, 'binding');
    const markdown = renderAlmanackMarkdown(data);

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `almanack-${timestamp}.md`;

    // Always non-project; routed into the Quilltap Uploads mount under
    // diagnostics/ rather than the catch-all _general/.
    const buffer = Buffer.from(markdown, 'utf-8');
    // The report's link meta (a system document) is written beside it with
    // the bytes (refactor 4.17 Phase 7); since Phase 8 part 2 it is the only
    // record, and what the report list finds it by.
    const uploadResult = await writeUserUploadToMountStore({
      filename,
      content: buffer,
      contentType: 'text/markdown',
      subfolder: 'diagnostics',
      meta: { category: 'DOCUMENT', source: 'SYSTEM', tags: [] },
    });

    const reportId = await options.persist({
      filename,
      storageKey: uploadResult.storageKey,
      mountLinkId: uploadResult.linkId,
      size: buffer.length,
      content: markdown,
    });

    moduleLogger.info('Almanack saved', {
      reportId,
      filename,
      storageKey: uploadResult.storageKey,
      size: buffer.length,
    });

    progress.finish();

    return {
      reportId,
      filename,
      storageKey: uploadResult.storageKey,
      size: buffer.length,
      content: markdown,
    };
  } catch (error) {
    progress.fail(getErrorMessage(error));
    throw error;
  }
}
