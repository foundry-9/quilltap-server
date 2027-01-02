/**
 * The server's start-up phase table.
 *
 * `SERVER_STARTUP_PHASES` is the server's start-up, run by `runServerStartup`
 * (`../run-phases.ts`) from `server/main.ts` before the listener opens, and
 * again from the unlock route after a start that stopped at the passphrase.
 * The array order is the run order. Each phase is one block of the start-up
 * that `register()` in the former `instrumentation.ts` held, never split and
 * never merged, so a throw stops or continues the same work it always did.
 *
 * This module loads before the database key is provisioned: it imports types
 * and `lib/error-utils.ts` and `lib/process/open-operations.ts` (neither of
 * which reaches the logger), and each `run` loads what it needs with
 * `await import()`. `provision-db-key` must finish before
 * anything loads the logger or `env`.
 *
 * Adding a phase: docs/developer/rules/platform.md, "Start-up phases".
 *
 * @module startup/phases/server
 */

import { getErrorMessage } from '@/lib/error-utils';
import { runOperation } from '@/lib/process/open-operations';
import type { StartupContext, StartupPhase } from './types';

const SERVER = ['server'] as const;

/**
 * The `context` field of the server start-up's own log lines and of a phase
 * error the runner logs (`errorLogContext`). Was `'instrumentation.register'`
 * until the 5.0 port's V4 moved the call out of `instrumentation.ts`.
 */
export const SERVER_STARTUP_LOG_CONTEXT = 'startup.server';

/** The context every phase after `boot-progress` has. */
function booted(ctx: StartupContext) {
  const { logger, startupState, startupProgress } = ctx;
  if (!logger || !startupState || !startupProgress) {
    throw new Error('Start-up phase ran before boot-progress loaded the logger and state');
  }
  return { logger, startupState, startupProgress };
}

/** A phase's own catch, at warn, with today's message. */
function warn(message: string) {
  return { level: 'warn' as const, message };
}

/**
 * What a fire-and-forget phase leaves running, marked open under the phase's
 * name, for a report of a held event loop: the runner's own mark ends when the
 * phase returns. Around the work itself and never around a wait for another
 * phase's.
 *
 * It takes a function, so that the mark is open from the work's first line and
 * counts what runs before the first wait. A throw there rejects the returned
 * promise, so a caller's `.catch` goes on that.
 */
function inBackground<T>(id: string, work: () => Promise<T>): Promise<T> {
  return runOperation(`start-up, in the background: ${id}`, work);
}

export const SERVER_STARTUP_PHASES: readonly StartupPhase[] = [
  // Instances stored in a cloud-synced folder (iCloud Drive, etc.) can have
  // their database files evicted to dataless placeholders. Opening one before
  // the provider rehydrates it yields "file is not a database" / partial reads
  // that wedge startup. Force the top-level data/ files to download BEFORE
  // anything — even the .dbkey below — reads them. Best-effort and bounded:
  // it never throws and a stalled download trips a stall guard rather than
  // hanging the boot. The logger isn't imported yet, so failures go to the
  // console; the existing retry-next-restart path is the backstop.
  {
    id: 'materialize-cloud-files',
    roles: SERVER,
    onError: 'propagate',
    async run() {
      try {
        const { materializeDataDirFiles } = await import('@/lib/startup/materialize-cloud-files');
        await materializeDataDirFiles();
      } catch (err) {
        console.warn(
          '[startup] cloud-file pre-materialization failed (continuing):',
          getErrorMessage(err),
        );
      }
    },
  },

  // Database key provisioning, before env validation. Must run before the
  // logger and env imports since those now allow an optional pepper. Uses the
  // standalone migration logger and the file-based .dbkey system.
  {
    id: 'provision-db-key',
    roles: SERVER,
    needs: ['materialize-cloud-files'],
    onError: 'propagate',
    async run() {
      const { provisionDbKey } = await import('@/lib/startup/dbkey');
      let dbKeyState: string = await provisionDbKey();

      // If dbkey returned needs-setup, check if there's an old pepper_vault
      // table in the plaintext DB that we can extract from
      if (dbKeyState === 'needs-setup') {
        try {
          const { getSQLiteDatabasePath } = await import('@/lib/paths');
          const fs = await import('fs');
          const dbPath = getSQLiteDatabasePath();

          if (fs.default.existsSync(dbPath)) {
            // Try to extract pepper from old pepper_vault using legacy system
            const { provisionPepper } = await import('@/lib/startup/pepper-vault');
            const legacyState = await provisionPepper();

            if (legacyState === 'resolved' || legacyState === 'needs-vault-storage') {
              // Successfully extracted pepper from old vault — write .dbkey file
              const { storeEnvPepperInDbKey, overrideDbKeyState } = await import('@/lib/startup/dbkey');
              // Override the state to allow storage
              overrideDbKeyState('needs-vault-storage');
              storeEnvPepperInDbKey('');
              dbKeyState = 'resolved';
            } else if (legacyState === 'needs-unlock') {
              // Old vault has a passphrase — user needs to unlock via old system first
              dbKeyState = 'needs-passphrase';
            }
          }
        } catch {
          // Legacy extraction failed — fall through to normal setup flow
        }
      }

      // Store state temporarily on global for transfer to startupState after import
      (global as any).__quilltapPepperState = dbKeyState;
    },
  },

  // Load the logger, the start-up state and the progress publisher, and hand
  // them to every later phase. The runner cannot set this phase's label: the
  // progress publisher is not loaded until this phase loads it.
  {
    id: 'boot-progress',
    roles: SERVER,
    needs: ['provision-db-key'],
    onError: 'propagate',
    async run(ctx) {
      const { logger } = await import('@/lib/logger');
      const { startupState } = await import('@/lib/startup/startup-state');
      const { startupProgress } = await import('@/lib/startup/progress');
      ctx.logger = logger;
      ctx.startupState = startupState;
      ctx.startupProgress = startupProgress;

      // No plugin module loads in this process until this start-up has run its
      // database migrations (cleared by `mark-migrations-settled`). Set on
      // every run: after an unlock the start-up runs again while the server
      // already answers requests, and the theme routes reach the plugin
      // loader. A start-up that stops before then (the version guard, an
      // instance lock conflict, an error thrown before the migrations finish)
      // leaves it set, so such an instance serves themes only. Failed
      // migrations stop the process.
      startupState.markStartupMigrationsPending();

      startupProgress.setCurrent('subsystem:booting');

      // Transfer pepper state from global to startupState
      if ((global as any).__quilltapPepperState) {
        startupState.setPepperState((global as any).__quilltapPepperState);
      }
    },
  },

  // If in locked mode, stop here and wait for the passphrase via the unlock
  // endpoint, which runs the start-up again.
  {
    id: 'locked-mode-gate',
    roles: SERVER,
    needs: ['boot-progress'],
    onError: 'propagate',
    async run(ctx) {
      const { logger, startupState, startupProgress } = booted(ctx);
      if (startupState.isLockedMode()) {
        startupState.setPhase('locked');
        startupProgress.setCurrent('subsystem:locked');
        logger.info('Server entering locked mode — passphrase required to proceed', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          dbKeyState: startupState.getPepperState(),
        });
        return 'halt';
      }

      logger.info('Server starting - initializing services', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        nodeVersion: process.version,
      });
    },
  },

  // Single-user mode is enforced before anything else, so the server never
  // starts with an unsupported authentication configuration.
  {
    id: 'enforce-single-user',
    roles: SERVER,
    needs: ['locked-mode-gate'],
    onError: 'propagate',
    async run() {
      const { enforceSingleUserMode } = await import('@/lib/startup/enforce-single-user');
      enforceSingleUserMode();
    },
  },

  // Refuse the retired database path variables (#405). The per-file database
  // path variables (lib/database/config.ts) no longer move a database;
  // QUILLTAP_DATA_DIR moves the instance. One that points elsewhere would have
  // this boot create and migrate an empty database in the data directory, so
  // stop before anything opens a database file. The thrown error reaches the
  // startup screen through `fail-startup`.
  {
    id: 'refuse-retired-db-paths',
    roles: SERVER,
    needs: ['enforce-single-user'],
    onError: 'fail-startup',
    async run() {
      const { assertNoRetiredDatabasePathOverrides } = await import('@/lib/database/config');
      assertNoRetiredDatabasePathOverrides();
    },
  },

  // Make the data directories, before any database access.
  {
    id: 'ensure-data-directories',
    roles: SERVER,
    needs: ['refuse-retired-db-paths'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger } = booted(ctx);
      const {
        ensureDataDirectoriesExist,
        getPlatform,
        getBaseDataDirWithSource,
      } = await import('@/lib/paths');

      const platform = getPlatform();
      const baseDirInfo = getBaseDataDirWithSource();
      const baseDir = baseDirInfo.path;

      logger.info('Quilltap data directory configuration', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        baseDir,
        source: baseDirInfo.source,
        sourceDescription: baseDirInfo.sourceDescription,
        platform,
      });

      logger.info('Phase 0: Ensuring data directories exist', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        platform,
        baseDir,
      });

      // Create directories first
      ensureDataDirectoriesExist();
    },
  },

  // Take the instance lock before anything copies, converts, guards or
  // migrates a database file. Another instance holding it stops start-up
  // here with the server left up, so the "Database In Use" screen can say
  // who; the migration layer and the backend re-claim the same lock later.
  // Once claimed, a stop signal or a failure before the backend connects
  // still closes the migration connection and releases the lock: start-up
  // registers a provisional teardown the backend replaces.
  {
    id: 'claim-instance-lock',
    roles: SERVER,
    needs: ['ensure-data-directories'],
    onError: 'fail-startup',
    async run() {
      const { claimInstanceLockForStartup } = await import('@/lib/startup/instance-lock-conflict');
      if (!(await claimInstanceLockForStartup())) {
        // The conflict is recorded (phase 'failed'); keep the server alive
        // for the lock-conflict screen, as the version guard does.
        return 'halt';
      }
      const { registerStartupTeardown } = await import('@/lib/startup/startup-teardown');
      registerStartupTeardown();
    },
  },

  // A pre-2.8 instance still in ~/.quilltap, on macOS or Windows, beside a
  // default instance that is new: tell the user, who moves it by hand. This
  // phase used to copy the old database and files across (`copy-legacy-data`);
  // it did so for any instance, a second one included, so it is retired
  // (#736) and nothing is copied.
  {
    id: 'notice-legacy-data',
    roles: SERVER,
    needs: ['claim-instance-lock'],
    onError: warn('Could not check for a pre-2.8 instance in the home folder'),
    async run(ctx) {
      const { logger, startupState } = booted(ctx);
      const { findUnmovedLegacyHomeData } = await import('@/lib/paths');
      const legacy = findUnmovedLegacyHomeData();
      if (!legacy) {
        logger.debug('No unmoved pre-2.8 instance in the home folder', { context: SERVER_STARTUP_LOG_CONTEXT });
        return;
      }
      logger.warn('A pre-2.8 instance is still in the home folder and was not copied; it is moved by hand', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        legacyBaseDir: legacy.legacyBaseDir,
        currentBaseDir: legacy.currentBaseDir,
      });
      startupState.addMigrationWarning(
        `An earlier establishment of yours still resides at ${legacy.legacyBaseDir}, and the House has left it ` +
          `precisely where it stands: nothing has been carried across to ${legacy.currentBaseDir}. ` +
          'Should you wish your former characters and chats restored to you, the Data Directory page of the Guide ' +
          'sets out how to move the old folder, a task best performed by your own hand.',
      );
    },
  },

  // Database encryption conversion (plaintext → encrypted). Only runs if the
  // pepper is resolved, the database file exists and it is plaintext. A failed
  // main-database conversion exits the process; the other two warn and go on.
  {
    id: 'encrypt-databases',
    roles: SERVER,
    needs: ['claim-instance-lock', 'notice-legacy-data'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger, startupState } = booted(ctx);
      if (startupState.isPepperResolved() && process.env.ENCRYPTION_MASTER_PEPPER) {
        // Close any existing database connections before encryption conversion.
        // During deferred startup (after passphrase unlock), the pepper-vault
        // provisioning or other code may have left connections open.
        try {
          const { closeSQLite } = await import('@/migrations/lib/database-utils');
          closeSQLite();
        } catch { /* ignore — module may not be loaded yet */ }

        const { getSQLiteDatabasePath, getLLMLogsDatabasePath, getMountIndexDatabasePath } = await import('@/lib/paths');
        const { getDatabaseEncryptionState } = await import('@/lib/startup/db-encryption-state');
        const { convertDatabaseToEncrypted } = await import('@/lib/startup/db-encryption-converter');
        const fsMod = await import('fs');

        const mainDbPath = getSQLiteDatabasePath();
        const llmLogsDbPath = getLLMLogsDatabasePath();
        const mountIndexDbPath = getMountIndexDatabasePath();
        const pepper = process.env.ENCRYPTION_MASTER_PEPPER;

        // Remove the copies an earlier start kept from before encryption,
        // once each database opens encrypted with the key. Before the
        // conversions, so a copy made this start survives until the next.
        {
          const { sweepPreEncryptionBackup } = await import('@/lib/startup/db-encryption-converter');
          for (const dbPath of [mainDbPath, llmLogsDbPath, mountIndexDbPath]) {
            const outcome = sweepPreEncryptionBackup(dbPath, pepper);
            logger.debug('Phase -0.5b: pre-encryption copy sweep', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath,
              outcome,
            });
          }
        }

        // Convert main database if it exists and is plaintext.
        // Skip on `unknown` (transient read failure) — re-encrypting a DB
        // we couldn't verify is far worse than waiting for the next restart.
        if (fsMod.default.existsSync(mainDbPath)) {
          const state = getDatabaseEncryptionState(mainDbPath);
          if (state === 'unknown') {
            logger.warn('Skipping main database encryption check — header read failed; will retry on next restart', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: mainDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting main database to encrypted format', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: mainDbPath,
            });

            try {
              convertDatabaseToEncrypted(mainDbPath, pepper);
              logger.info('Main database encryption conversion complete', {
                context: SERVER_STARTUP_LOG_CONTEXT,
              });
            } catch (convErr) {
              logger.error('Main database encryption conversion FAILED', {
                context: SERVER_STARTUP_LOG_CONTEXT,
                error: getErrorMessage(convErr),
              });
              // Fatal — can't proceed with inconsistent encryption state
              const { exitAfterFailedStartup } = await import('@/lib/startup/exit-after-failed-startup');
              await exitAfterFailedStartup('main database encryption conversion failed');
            }
          }
        }

        // Convert LLM logs database if it exists and is plaintext
        if (fsMod.default.existsSync(llmLogsDbPath)) {
          const state = getDatabaseEncryptionState(llmLogsDbPath);
          if (state === 'unknown') {
            logger.warn('Skipping LLM logs encryption check — header read failed; will retry on next restart', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: llmLogsDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting LLM logs database to encrypted format', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: llmLogsDbPath,
            });

            try {
              convertDatabaseToEncrypted(llmLogsDbPath, pepper);
              logger.info('LLM logs database encryption conversion complete', {
                context: SERVER_STARTUP_LOG_CONTEXT,
              });
            } catch (convErr) {
              logger.warn('LLM logs database encryption conversion failed — continuing', {
                context: SERVER_STARTUP_LOG_CONTEXT,
                error: getErrorMessage(convErr),
              });
              // Non-fatal for LLM logs — they're expendable
            }
          }
        }

        // Convert mount index database if it exists and is plaintext
        if (fsMod.default.existsSync(mountIndexDbPath)) {
          const state = getDatabaseEncryptionState(mountIndexDbPath);
          if (state === 'unknown') {
            logger.warn('Skipping mount index encryption check — header read failed; will retry on next restart', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: mountIndexDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting mount index database to encrypted format', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              dbPath: mountIndexDbPath,
            });

            try {
              convertDatabaseToEncrypted(mountIndexDbPath, pepper);
              logger.info('Mount index database encryption conversion complete', {
                context: SERVER_STARTUP_LOG_CONTEXT,
              });
            } catch (convErr) {
              logger.warn('Mount index database encryption conversion failed — continuing', {
                context: SERVER_STARTUP_LOG_CONTEXT,
                error: getErrorMessage(convErr),
              });
              // Non-fatal for mount index — it can be rebuilt
            }
          }
        }
      }
    },
  },

  // The version guard, before the migrations: an older app version must not
  // run against a database that was touched by a newer version (which could
  // have run schema-altering migrations).
  {
    id: 'version-guard',
    roles: SERVER,
    needs: ['encrypt-databases'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger, startupState } = booted(ctx);
      const { checkVersionGuard } = await import('@/lib/startup/version-guard');
      const versionGuardResult = await checkVersionGuard();

      if (versionGuardResult.blocked) {
        logger.error('Version guard: database was modified by a newer Quilltap version', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          currentVersion: versionGuardResult.currentVersion,
          highestVersion: versionGuardResult.highestVersion,
        });
        startupState.setVersionGuardBlock({
          currentVersion: versionGuardResult.currentVersion,
          highestVersion: versionGuardResult.highestVersion,
        });
        // Keep server alive for Electron UI but block all data access
        return 'halt';
      }
    },
  },

  // The mount index file, before anything could make a new one. Missing or
  // empty where the main database names stores it held, it stops start-up with
  // the server left up, and the page names the file. Before the optimize,
  // which would back up an empty one.
  {
    id: 'mount-index-gate',
    roles: SERVER,
    needs: ['version-guard'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger, startupState } = booted(ctx);
      const { findMountIndexProblem } = await import('@/lib/startup/mount-index-gate');
      const problem = await findMountIndexProblem();
      if (problem) {
        logger.error('The mount index database is missing or empty, and the main database names stores that it holds; start-up stops and makes nothing', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          ...problem,
        });
        startupState.setFileProblem(problem);
        return 'halt';
      }
    },
  },

  // Daily backup + optimize, before the migrations. First launch of each
  // local day: back up (24 h gated, as ever), then VACUUM / ANALYZE /
  // PRAGMA optimize all three databases, exactly as `quilltap db optimize`
  // does. Never fatal.
  {
    id: 'daily-db-optimize',
    roles: SERVER,
    needs: ['version-guard', 'mount-index-gate'],
    onError: { level: 'error', message: 'Daily database optimize failed — continuing startup' },
    async run() {
      const { runDailyDbOptimize } = await import('@/lib/startup/daily-db-optimize');
      await runDailyDbOptimize();
    },
  },

  // Run the migrations, before anything else touches the data, so it is
  // compatible before any API request. A failed run exits the process. The
  // highest-version marker is stored as soon as the first migration of the
  // run is recorded (and again after a successful run, which also raises the
  // key file's floor), so a run that fails or is killed partway still leaves
  // the database refusing older versions.
  {
    id: 'run-migrations',
    roles: SERVER,
    needs: ['version-guard', 'mount-index-gate', 'daily-db-optimize'],
    onError: 'fail-startup',
    progress: { rawLabel: 'subsystem:migrations:start', statePhase: 'migrations' },
    async run(ctx) {
      const { logger, startupState, startupProgress } = booted(ctx);
      const { MigrationRunner } = await import('@/migrations');
      const migrationRunner = new MigrationRunner();

      logger.info('Running startup migrations', {
        context: SERVER_STARTUP_LOG_CONTEXT,
      });

      const { storeCurrentVersion } = await import('@/lib/startup/version-guard');
      const migrationResult = await migrationRunner.runMigrations({
        // This version has now changed the database: an older one must not
        // open it, whatever becomes of the rest of the run (#724). Only the
        // marker inside the database is stored here. The key file's floor
        // waits for a run that succeeds, so that restoring the database
        // from a backup is enough to let the previous version back in.
        onFirstMigrationRecorded: () => storeCurrentVersion({ keyFile: false }),
      });

      if (!migrationResult.success) {
        logger.error('Migrations failed - cannot start server', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          failedMigrations: migrationResult.failed,
          error: migrationResult.error,
          migrationsRun: migrationResult.migrationsRun,
          migrationsSkipped: migrationResult.migrationsSkipped,
        });
        // Exit with code 1 to prevent container from starting with incompatible data
        const { exitAfterFailedStartup } = await import('@/lib/startup/exit-after-failed-startup');
        await exitAfterFailedStartup('migrations failed');
      }

      logger.info('Migrations completed successfully', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        migrationsRun: migrationResult.migrationsRun,
        migrationsSkipped: migrationResult.migrationsSkipped,
        deferred: migrationResult.deferred,
        unanswered: migrationResult.unanswered,
        totalDurationMs: migrationResult.totalDurationMs,
      });

      // Mark migrations as complete
      startupState.markMigrationsComplete();
      startupProgress.publish({ rawLabel: 'subsystem:migrations:complete', detail: `${migrationResult.migrationsRun} migrations run, ${migrationResult.migrationsSkipped} already current` });

      // Store current version in instance_settings so future older versions
      // know not to touch this database. Already done if a migration ran;
      // this covers the start that ran none.
      await storeCurrentVersion();

      // Clean up migration runner's database connection
      await migrationRunner.cleanup();
    },
  },

  // Auto-repair TEXT embeddings. Hot-reloads can cause embeddings to be
  // written as JSON text instead of Float32 BLOBs. This converts any TEXT
  // embeddings back to BLOBs. Non-fatal.
  {
    id: 'repair-text-embeddings',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: warn('TEXT embedding repair failed, continuing startup'),
    async run() {
      const { repairTextEmbeddings } = await import('@/lib/startup/repair-text-embeddings');
      await repairTextEmbeddings();
    },
  },

  // The database is migrated: the saved plugin on/off choices can be read,
  // and the plugin loader may load plugin modules from here on.
  {
    id: 'mark-migrations-settled',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: 'fail-startup',
    async run(ctx) {
      const { startupState } = booted(ctx);
      startupState.markStartupMigrationsSettled();
    },
  },

  // Check npm-installed plugins for updates. Startup only checks and says so;
  // it installs nothing (the user upgrades from Settings > Plugins >
  // Upgrades). The check waits for the plugin load below, runs in the
  // background without holding startup, and only when an npm-installed
  // plugin exists.
  {
    id: 'plugin-updates',
    roles: SERVER,
    needs: ['run-migrations', 'mark-migrations-settled'],
    onError: 'fail-startup',
    progress: {
      rawLabel: 'subsystem:plugin-updates:start',
      prettyLabel: 'Polishing the plugin brass',
      statePhase: 'plugin-updates',
    },
    async run(ctx) {
      const { logger, startupState } = booted(ctx);
      startupState.markPluginUpdateCheckStarted();

      void (async () => {
        try {
          // Waits for the plugin load (the same one `initialize-plugins` runs:
          // initializePlugins is idempotent, so this never loads twice).
          const { initializePlugins: awaitPluginLoad } = await import('@/lib/startup/plugin-initialization');
          await awaitPluginLoad();

          await inBackground('plugin-updates', async () => {
            const { getInstalledPlugins } = await import('@/lib/plugins/installer');
            const npmPlugins = await getInstalledPlugins('site');
            if (npmPlugins.length === 0) {
              logger.debug('No npm-installed plugins; skipping the update check', {
                context: SERVER_STARTUP_LOG_CONTEXT,
              });
              startupState.clearPluginUpdateCheckPending();
              return;
            }

            const { checkForUpdates, summarizeUpdateCheck } = await import('@/lib/plugins/version-checker');
            const check = summarizeUpdateCheck(await checkForUpdates());
            startupState.setPluginUpdateCheck(check);

            logger.info('Plugin update check complete', {
              context: SERVER_STARTUP_LOG_CONTEXT,
              checked: npmPlugins.length,
              available: check.available.map(u => `${u.packageName}@${u.currentVersion} -> ${u.latestVersion}`),
              needsNewerQuilltap: check.needsNewerQuilltap.map(u => `${u.packageName}@${u.latestVersion} (${u.needsQuilltapVersion})`),
            });
          });
        } catch (pluginUpdateError) {
          startupState.clearPluginUpdateCheckPending();
          logger.warn('Plugin update check failed; nothing was changed', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(pluginUpdateError),
          });
        }
      })();
    },
  },

  // Load the plugins. The module loads before the state phase and label are
  // set, as it always has, so they stay in `run`.
  {
    id: 'initialize-plugins',
    roles: SERVER,
    needs: ['plugin-updates', 'mark-migrations-settled'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger, startupState, startupProgress } = booted(ctx);
      const { initializePlugins } = await import('@/lib/startup/plugin-initialization');
      startupState.setPhase('plugins');
      startupProgress.setCurrent('subsystem:plugins:start');
      const result = await initializePlugins();
      const ok = result.kind === 'loaded' || (result.kind === 'themesOnly' && result.errors.length === 0);

      if (ok) {
        logger.info('Plugin system initialized successfully', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          kind: result.kind,
          total: result.stats.total,
          enabled: result.stats.enabled,
          disabled: result.stats.disabled,
          errors: result.stats.errors,
        });
      } else {
        logger.error('Plugin system initialization failed', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          kind: result.kind,
          stats: result.stats,
          errors: result.errors,
        });
      }
    },
  },

  // Initialize file storage. The module loads before the state phase and
  // label are set, as it always has, so they stay in `run`.
  {
    id: 'file-storage',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: 'fail-startup',
    async run(ctx) {
      const { startupState, startupProgress } = booted(ctx);
      const { fileStorageManager } = await import('@/lib/file-storage/manager');
      startupState.setPhase('file-storage');
      startupProgress.setCurrent('subsystem:file-storage:start');
      if (!fileStorageManager.isInitialized()) {
        await fileStorageManager.initialize();
      }
    },
  },

  // Verify the structural tables (bug 176). Ledgered migrations are never
  // asked again, so this is the one boot step that looks at the mount-index
  // and help-chunks tables. Damage is logged and reported by /api/health; it
  // does not stop the boot.
  {
    id: 'verify-structural-tables',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: warn('Structural table check could not run, continuing startup'),
    async run() {
      const { verifyStructuralTables } = await import('@/lib/startup/verify-structural-tables');
      await verifyStructuralTables();
    },
  },

  // Clear interrupted document store work. A conversion or scan that a
  // previous run did not live to finish left its "in progress" mark behind.
  // Clear those before anything reads them, and before anything writes:
  // every writer refuses a store marked as mid-conversion (#424), so the
  // seeding and backfills below would be turned away from a store nothing is
  // converting. First, the stores that an import had begun to build and never
  // swapped in (S11.P8): they carry such a mark too, and go.
  {
    id: 'settle-interrupted-store-work',
    roles: SERVER,
    needs: ['verify-structural-tables'],
    onError: warn('Could not clear interrupted document store work, continuing startup'),
    async run(ctx) {
      const { removeLeftStoreBuilds } = await import('@/lib/mount-index/store-builds');
      try {
        removeLeftStoreBuilds();
      } catch (error) {
        booted(ctx).logger.warn('Could not remove the document stores an import had begun', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(error),
        });
      }
      const { settleInterruptedStoreWork } = await import('@/lib/mount-index/store-admin');
      await settleInterruptedStoreWork();
    },
  },

  // Make sure of the three built-in stores (Quilltap General, Quilltap
  // Uploads, Lantern Backgrounds). The migrations that made them never run
  // again, so an instance that lost them (a wipe before 5.1, a store deleted
  // by hand) gets them back here. After the interrupted-work step, as every
  // store writer is, and before the seeding and General's own steps.
  {
    id: 'ensure-built-in-stores',
    roles: SERVER,
    needs: ['verify-structural-tables', 'settle-interrupted-store-work'],
    onError: warn('Could not make sure of the built-in document stores, continuing startup'),
    async run() {
      const { ensureBuiltInStores } = await import('@/lib/mount-index/built-in-stores');
      await ensureBuiltInStores();
    },
  },

  // Seed initial data (first startup only): default character(s) when the
  // database is empty. Runs after file storage and the structural-table check,
  // which creates every mount-index table: seeding before them left the sample
  // characters as bare rows whose vault writes failed (no doc_mount_files
  // yet). The state phase and label are set before the seeding's own catch,
  // as they always were. Seeding failure does not block startup.
  {
    id: 'seed-initial-data',
    roles: SERVER,
    needs: ['file-storage', 'verify-structural-tables', 'settle-interrupted-store-work'],
    onError: warn('Error during initial data seeding, continuing startup'),
    progress: { rawLabel: 'subsystem:seeding', statePhase: 'seeding' },
    async run() {
      const { seedInitialData } = await import('@/lib/startup/seed-initial-data');
      await seedInitialData();
    },
  },

  // Character vault backfill (fire-and-forget). For every Character that
  // isn't already linked to a character document store, create a
  // database-backed vault, scaffold the preset structure, and populate it
  // with the character's current data. Idempotent — linked characters are
  // skipped.
  //
  // Runs asynchronously so the sync SQLCipher writes (hundreds to thousands,
  // depending on character count and prompt/scenario density) don't stall the
  // event loop during startup. New vaults will be picked up on the next
  // mount-point scan pass. Its promise finishes well after the server is
  // `isReady`, so `track-background-settling` holds the UI startup gate until
  // it settles; it stays resolved if the import fails, so it can't wedge the
  // gate.
  {
    id: 'character-vault-backfill',
    roles: SERVER,
    needs: ['settle-interrupted-store-work'],
    onError: warn('Failed to import character vault backfill module'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { backfillCharacterVaults } = await import('@/lib/startup/backfill-character-vaults');
      ctx.vaultBackfillSettled = inBackground('character-vault-backfill', () => backfillCharacterVaults()
        .then(async () => {
          // Store names: one case-insensitive namespace, each live vault
          // named after its character, every unlinked vault retired to
          // "<Name> Version <timestamp> Store". After the backfill, so a
          // vault awaiting adoption is adopted before it could be retired.
          // A no-op when the instance already conforms.
          // One that cannot read the characters or the stores renames nothing.
          try {
            const { reconcileStoreNames } = await import(
              '@/lib/mount-index/reconcile-store-names'
            );
            await reconcileStoreNames('boot');
          } catch (error) {
            logger.warn('Store-name reconcile failed at boot; the stores keep their names', {
              error: getErrorMessage(error),
            });
          }

          // Open-document rows name their store by id. Rows written before
          // that (by name) are pointed at the id here, once, so renaming a
          // store cannot orphan them. A no-op when every row holds an id.
          try {
            const { reconcileChatDocumentStores } = await import(
              '@/lib/chat-documents/store-ref'
            );
            await reconcileChatDocumentStores('boot');
          } catch (error) {
            logger.warn('Chat-document store reconcile failed at boot; rows still open by name', {
              error: getErrorMessage(error),
            });
          }

          // Chained after backfill so newly created vaults (already in the
          // new shape) aren't visited a second time for no reason.
          const { migrateVaultPhysicalFiles } = await import(
            '@/lib/startup/migrate-vault-physical-files'
          );
          await migrateVaultPhysicalFiles();

          // One-time projection of every linked vault's wardrobe into the
          // Wardrobe/<title>.md + Outfits/<name>.md folder layout, deleting
          // the legacy wardrobe.json on the way out. Gated by an
          // instance_settings flag so steady-state startups no-op.
          const { refreshVaultWardrobe } = await import(
            '@/lib/startup/refresh-vault-wardrobe'
          );
          await refreshVaultWardrobe();

          // Wardrobe vault cutover for shared items: move the legacy
          // `characterId = null` archetype rows into the Quilltap General
          // mount's Wardrobe/ folder and drop them from the DB. Must run
          // here (post mount-index init), not as a migration. Idempotent.
          const { moveSharedWardrobeToGeneral } = await import(
            '@/lib/startup/move-shared-wardrobe-to-general'
          );
          await moveSharedWardrobeToGeneral();

          // Conversation summary files are named (and their frontmatter
          // title stamped) from the chat's title at the last fold; chats are
          // retitled between folds. Rename each to its chat's current title,
          // matched by the frontmatter conversationId. No-op when they agree.
          const { syncConversationSummaryTitles } = await import(
            '@/lib/startup/sync-conversation-summary-titles'
          );
          await syncConversationSummaryTitles();

          // One-time scan that enqueues a head-and-shoulders portrait-prompt
          // backfill job for every character that has appearance text but no
          // `headAndShouldersPrompt` yet (avatars prefer that variant). Jobs
          // are enqueued (never run inline) so a large library can't block
          // startup; gated by an instance_settings flag. Runs last so every
          // character already has a vault to write the result back into.
          const { enqueueHeadShouldersBackfill } = await import(
            '@/lib/startup/enqueue-headshoulders-backfill'
          );
          await enqueueHeadShouldersBackfill();
        }))
        .catch((backfillError) => {
          logger.warn('Error during character vault backfill or physical-file migration', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(backfillError),
          });
        });
    },
  },

  // Document mount point scan, after the filesystem is ready.
  // Fire-and-forget: the scan runs asynchronously so large vaults don't block
  // server startup. `requeue-unembedded-chunks` waits for both passes and asks
  // for the vectors of what they chunked.
  //
  // Two passes. The database-backed stores (vaults, project and group
  // stores, General) are what server-rendered pages read, so the startup
  // gate waits for them. Folders on disk scan afterwards, outside the
  // gate: their scan time is bounded only by the folder, and a store
  // pointed at an iCloud-synced ~/Documents once held the gate for its
  // whole five-minute cap.
  {
    id: 'mount-point-scan',
    roles: SERVER,
    needs: ['file-storage'],
    onError: warn('Error initializing document mount point scanner, continuing startup'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { scanAllMountPoints } = await import('@/lib/mount-index/scan-runner');
      const { getRepositories } = await import('@/lib/repositories/factory');
      // First: every pass below trusts what a link says of its chunks.
      const countsSettled = inBackground('mount-point-scan', () => getRepositories().docMountFileLinks.settleChunkCounts())
        .then((putAtNone) => {
          if (putAtNone > 0) logger.info('Files that lack their search chunks will be chunked again', { context: SERVER_STARTUP_LOG_CONTEXT, files: putAtNone });
        })
        .catch((settleError) => {
          logger.warn('Could not check what the files of document stores say of their chunks', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(settleError),
          });
        });
      const mountScanSettled = countsSettled
        .then(() => inBackground('mount-point-scan', () => scanAllMountPoints({ only: 'database' })))
        .catch((scanError) => {
          logger.warn('Document mount point scan failed', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(scanError),
          });
        })
        // Uploads stored before bug 260 carry no extracted text; give them
        // what new uploads get at ingest. A no-op once they all have it.
        .then(async () => {
          const { backfillUploadBlobText } = await import('@/lib/mount-index/backfill-upload-blob-text');
          await inBackground('mount-point-scan', backfillUploadBlobText);
        })
        .catch((backfillError) => {
          logger.warn('Uploaded-blob text backfill could not start', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(backfillError),
          });
        });
      ctx.mountScanSettled = mountScanSettled;

      // Not part of mountScanSettled: the gate releases without it.
      ctx.folderScanSettled = mountScanSettled
        .then(() => inBackground(
          'mount-point-scan',
          () => scanAllMountPoints({ only: 'filesystem', reportStartupProgress: false }),
        ))
        .catch((scanError) => {
          logger.warn('Filesystem document store scan failed', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(scanError),
          });
        });
    },
  },

  // Reap orphaned doc-store children (Bug 9). Sweep links/folders/documents
  // whose mount point no longer exists — orphans a pre-fix non-atomic store
  // delete (or a hand-built index) left behind. Read connections keep FKs
  // off, so these sit silent until a backup carries them into a restore that
  // fails with a FK error. Cheap, synchronous, and idempotent; the daily
  // maintenance sweep repeats it.
  {
    id: 'reap-orphaned-store-children',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: warn('Error reaping orphaned doc-store children, continuing startup'),
    async run() {
      const { getRepositories } = await import('@/lib/repositories/factory');
      await getRepositories().docMountFileLinks.sweepOrphanedStoreChildren();
    },
  },

  // Project store backfill. For every project, ensure its official document
  // store is populated with the four overlay files (description.md /
  // instructions.md / state.json / properties.json). The project-store read
  // overlay reads from these files with no DB-column fallback, so they must
  // exist before any overlay read. The cutover migration populates them
  // authoritatively; this is the self-heal for imports and any project a
  // blocked migration left storeless while its columns still exist.
  // Synchronous so files exist before the first request hits.
  {
    id: 'project-store-backfill',
    roles: SERVER,
    needs: ['settle-interrupted-store-work'],
    onError: warn('Error during project store backfill, continuing startup'),
    async run() {
      const { backfillProjectStores } = await import('@/lib/startup/backfill-project-stores');
      await backfillProjectStores();
    },
  },

  // Built-in roleplay templates now have fixed ids (#190). The migration
  // re-pointed the main database; a project's pointer lives in its store,
  // so it is re-pointed here, through the repository, once the stores exist.
  // A no-op once the migration's re-key map has been applied and cleared.
  {
    id: 'rekey-project-roleplay-templates',
    roles: SERVER,
    needs: ['project-store-backfill'],
    onError: warn('Error re-pointing projects at built-in roleplay templates, continuing startup'),
    async run() {
      const { rekeyProjectRoleplayTemplatePointers } = await import('@/lib/startup/rekey-project-roleplay-template-pointers');
      await rekeyProjectRoleplayTemplatePointers();
    },
  },

  // Ensure project scenario infrastructure. For every project, make sure
  // `officialMountPointId` is populated (creating a `Project Files: <name>`
  // store if needed) and the `Scenarios/` folder exists inside it.
  // Idempotent — steady-state boots are a no-op for healed projects.
  // Synchronous so newly created stores are visible before the first request
  // hits.
  {
    id: 'project-scenarios',
    roles: SERVER,
    needs: ['project-store-backfill'],
    onError: warn('Error ensuring project scenario infrastructure, continuing startup'),
    async run() {
      const { ensureProjectScenariosForAllProjects } = await import(
        '@/lib/startup/ensure-project-scenarios'
      );
      await ensureProjectScenariosForAllProjects();
    },
  },

  // Group store backfill, then the scenario/knowledge infrastructure. Groups
  // mirror projects: each group's official store holds description.md /
  // properties.json / state.json plus Scenarios/ and Knowledge/ folders.
  // Backfill populates store files for any group whose store is missing them
  // (imports / a blocked migration), then `group-scenarios` ensures the
  // official store pointer and the two folders exist. Both idempotent and
  // synchronous so stores are visible before the first request hits.
  {
    id: 'group-store-backfill',
    roles: SERVER,
    needs: ['settle-interrupted-store-work'],
    onError: warn('Error during group store backfill, continuing startup'),
    async run() {
      const { backfillGroupStores } = await import('@/lib/startup/backfill-group-stores');
      await backfillGroupStores();
    },
  },
  {
    id: 'group-scenarios',
    roles: SERVER,
    needs: ['group-store-backfill'],
    onError: warn('Error ensuring group scenario infrastructure, continuing startup'),
    async run() {
      const { ensureGroupScenariosForAllGroups } = await import(
        '@/lib/startup/ensure-group-scenarios'
      );
      await ensureGroupScenariosForAllGroups();
    },
  },

  // Companion: ensure the instance-wide "Quilltap General" mount has its
  // Scenarios/ folder. Idempotent and silent when the provisioning
  // migration hasn't run yet (returns null mountPointId).
  {
    id: 'general-scenarios-folder',
    roles: SERVER,
    needs: ['settle-interrupted-store-work', 'ensure-built-in-stores'],
    onError: warn('Error ensuring general scenarios folder, continuing startup'),
    async run() {
      const { resolveScenarioLocation } = await import('@/lib/scenarios/location');
      const { getRepositories } = await import('@/lib/repositories/factory');
      await resolveScenarioLocation('general', null, getRepositories(), { ensure: true });
    },
  },

  // Companion: ensure the instance-wide "Quilltap General" mount has its
  // root state.json (the bottom tier of the state cascade). Idempotent and
  // silent when the mount hasn't been provisioned yet; never heals existing
  // content.
  {
    id: 'general-state-file',
    roles: SERVER,
    needs: ['settle-interrupted-store-work', 'ensure-built-in-stores'],
    onError: warn('Error ensuring general state.json, continuing startup'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { ensureGeneralStateFile } = await import(
        '@/lib/mount-index/general-state'
      );
      const seeded = await ensureGeneralStateFile();
      if (seeded) {
        logger.info('Seeded general state.json in the Quilltap General mount', {
          context: SERVER_STARTUP_LOG_CONTEXT,
        });
      }
    },
  },

  // Settle legacy file references (refactor 4.17 file identity, Phase 4).
  // The migration `retarget-file-references-to-links-v1` re-addressed the
  // main database's references to link ids. What it could not reach is
  // done here, through the write doors: disk-keyed `files` rows are filed
  // into a store, and project backgrounds and item pictures are rewritten.
  // After the vault backfills (items live in vaults) and the database-store
  // scan; held inside the UI gate (`track-background-settling`), so no one is
  // editing while it runs. A no-op once it has recorded
  // `fileReferenceRetarget: "done"` and `fileReferenceSweepArchive: "done"`.
  {
    id: 'settle-legacy-file-references',
    roles: SERVER,
    needs: ['character-vault-backfill', 'mount-point-scan'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger } = booted(ctx);
      ctx.fileReferencesSettled = Promise.allSettled([ctx.vaultBackfillSettled, ctx.mountScanSettled])
        .then(async () => {
          const { settleLegacyFileReferences } = await import('@/lib/startup/settle-legacy-file-references');
          await inBackground('settle-legacy-file-references', settleLegacyFileReferences);
        })
        .catch(async (settleError) => {
          logger.warn('Error settling legacy file references; it runs again next boot', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(settleError),
          });
        });
    },
  },

  // Start the background schedulers, the job processor and the mount watchers
  // (non-critical). One phase: a throw skips the rest of the block.
  {
    id: 'schedulers-and-watchers',
    roles: SERVER,
    needs: ['initialize-plugins', 'file-storage'],
    onError: warn('Error starting background schedulers, continuing startup'),
    async run(ctx) {
      const { logger } = booted(ctx);

      // First, so that what the rest starts is seen: a log line whenever
      // something holds the event loop, until the server shuts down.
      const { startHeldLoopReports } = await import('@/lib/process/event-loop-delay');
      const { registerShutdownDrain } = await import('@/lib/process-lifecycle');
      const stopHeldLoopReports = startHeldLoopReports();
      registerShutdownDrain('held event loop reports', async () => stopHeldLoopReports());

      const { scheduleCleanup } = await import('@/lib/background-jobs/scheduled-cleanup');
      scheduleCleanup();

      // Memory maintenance: one MEMORY_MAINTENANCE job per character, daily.
      const { scheduleMemoryMaintenance } = await import('@/lib/memory/maintenance/scheduler');
      scheduleMemoryMaintenance();

      const { scheduleMaintenance } = await import('@/lib/background-jobs/scheduled-maintenance');
      scheduleMaintenance();

      // Always starts; each run sweeps only while the Concierge's summary
      // classifier is on (Settings → The Concierge).
      const { scheduleDangerScan } = await import('@/lib/background-jobs/scheduled-danger-scan');
      await scheduleDangerScan();

      // Reconcile autonomous-room rows that were mid-run when the server
      // last shut down. Must happen BEFORE scheduleAutonomousRooms() ticks,
      // so we don't race a fresh schedule against a stuck-running row.
      try {
        const { reconcileAutonomousRunsAtStartup } = await import('@/lib/services/chat-message/autonomous-room.service');
        await reconcileAutonomousRunsAtStartup();
      } catch (reconcileError) {
        logger.warn('Failed to reconcile autonomous-room runs at startup, continuing', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(reconcileError),
        });
      }

      // Chats whose opening a restart broke off go back to 'pending', so the
      // next visit (or run start) resumes them from the phase they reached.
      try {
        const { reconcileStaleOpeningsAtStartup } = await import('@/lib/chat/opening/run');
        const { getRepositories } = await import('@/lib/repositories/factory');
        await reconcileStaleOpeningsAtStartup(getRepositories());
      } catch (openingError) {
        logger.warn('Failed to reconcile broken-off chat openings at startup, continuing', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(openingError),
        });
      }

      const { scheduleAutonomousRooms } = await import('@/lib/background-jobs/scheduled-autonomous-rooms');
      scheduleAutonomousRooms();

      // Resume jobs left pending by the last run. This used to wait for the
      // first poll of `GET /api/v1/system/jobs`, which started the processor
      // as a side effect; a read no longer writes, so boot starts it.
      const { ensureProcessorRunning } = await import('@/lib/background-jobs/processor');
      ensureProcessorRunning();
      logger.debug('Background-job processor started at boot', { context: SERVER_STARTUP_LOG_CONTEXT });

      // Start mount point watchers for real-time Scriptorium re-indexing
      const { startMountWatchers } = await import('@/lib/mount-index/watcher');
      startMountWatchers().catch((watcherError) => {
        logger.error('The folders of the document stores are not watched until the next start', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(watcherError),
        });
      });

      // Stop the mount watchers in the shutdown drain, ahead of the database close.
      const { registerWatcherShutdownDrain } = await import('@/lib/startup/watcher-shutdown');
      registerWatcherShutdownDrain();

      logger.info('Background schedulers and filesystem watchers started', {
        context: SERVER_STARTUP_LOG_CONTEXT,
      });
    },
  },

  // Reconcile half-rendered / un-embedded conversations. Self-heal for the
  // Scriptorium pipeline: re-enqueue a CONVERSATION_RENDER for any chat with
  // real messages but no rendered Markdown, or with interchange chunks that
  // were never embedded (e.g. the embedder was down when the turn fired).
  // Fire-and-forget so a backlog can't delay readiness; a no-op on a healthy
  // instance. Runs every boot because the gap recurs. Enqueued here, after
  // the job processor is available.
  {
    id: 'reconcile-conversation-rendering',
    roles: SERVER,
    needs: ['schedulers-and-watchers'],
    onError: warn('Failed to import conversation render reconciliation module'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { reconcileConversationRendering } = await import(
        '@/lib/startup/reconcile-conversation-rendering'
      );
      inBackground('reconcile-conversation-rendering', reconcileConversationRendering).catch((reconcileError) => {
        logger.warn('Conversation render reconciliation failed', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(reconcileError),
        });
      });
    },
  },

  // Reconcile the chat-message full-text search index. The index is
  // trigger-maintained, but a table rebuild of `chat_messages` would drop
  // those triggers silently and leave search quietly stale. Replay the IF NOT
  // EXISTS DDL and compare eligible rows against indexed rows; rebuild only on
  // a mismatch. Two indexed counts on a healthy instance. Awaited rather than
  // fire-and-forget: it is a no-op in the common case, and a stale index is
  // what the search bar reads the moment the UI is up.
  {
    id: 'reconcile-chat-message-fts',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: warn('Chat message FTS reconciliation failed'),
    async run() {
      const { reconcileChatMessageFts } = await import(
        '@/lib/startup/reconcile-chat-message-fts'
      );
      await reconcileChatMessageFts();
    },
  },

  // Reconcile the help index against the help files on disk. Every help file
  // is re-read and compared by content hash: new and edited pages are
  // rewritten and re-sliced, deleted ones pruned, and a HELP_DOC embedding job
  // is queued for any page missing its own vector or a section's. Only help
  // docs are touched — never memories or store chunks. Awaited: it is file
  // reads plus two small queries when nothing changed, and it must finish its
  // writes before `reconcile-embedding-dimensions` can enqueue a reindex whose
  // job-child sync would otherwise race it.
  {
    id: 'reconcile-help-docs',
    roles: SERVER,
    needs: ['run-migrations'],
    onError: warn('Help doc reconciliation failed'),
    async run() {
      const { ensureHelpDocsSynced } = await import('@/lib/help/help-doc-sync');
      await ensureHelpDocsSynced();
    },
  },

  // Reconcile embedding dimensions against the default profile. There is one
  // embedding standard per instance — the default profile's output. This pass
  // deletes non-conforming vector-index entries, snaps index metadata, and
  // enqueues a mismatched-dim reindex for anything that needs re-embedding
  // (stale chats included — conversation-chunk embeddings are never
  // cold-tiered). Fire-and-forget: a large backlog must not delay readiness;
  // a no-op (COUNT-only) on a conforming corpus. Runs every boot because the
  // gap recurs (killed reindexes, restored backups, provider outages).
  {
    id: 'reconcile-embedding-dimensions',
    roles: SERVER,
    needs: ['reconcile-help-docs'],
    onError: warn('Failed to import embedding dimension reconciliation module'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { reconcileEmbeddingDimensions } = await import(
        '@/lib/startup/reconcile-embedding-dimensions'
      );
      ctx.embeddingDimensionsSettled = inBackground('reconcile-embedding-dimensions', reconcileEmbeddingDimensions).catch((dimReconcileError) => {
        logger.warn('Embedding dimension reconciliation failed', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(dimReconcileError),
        });
      });
    },
  },

  // Queue an embedding job for every document chunk that has no vector: one a
  // scan just made, and one whose job was lost or gave up while the provider was
  // down. Behind the start-up, after the database stores' scan, the upload-text
  // pass and the folders' scan, whose chunks it asks for itself, so that no store
  // depends on the watcher's listener. After the dimension reconcile, whose
  // reindex takes only vectors of the wrong width and leaves a chunk with none to
  // this phase. Every boot, because the
  // gap recurs; the daily maintenance runs the same pass.
  {
    id: 'requeue-unembedded-chunks',
    roles: SERVER,
    needs: ['mount-point-scan', 'reconcile-embedding-dimensions'],
    onError: warn('Failed to import the pass over document chunks without a vector'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { requeueUnembeddedChunks } = await import('@/lib/startup/requeue-unembedded-chunks');
      void Promise.allSettled([ctx.mountScanSettled, ctx.folderScanSettled, ctx.embeddingDimensionsSettled])
        .then(() => inBackground('requeue-unembedded-chunks', () => requeueUnembeddedChunks({ act: true })))
        .catch((requeueError) => {
          logger.warn('Document chunks without a vector could not be queued; the daily maintenance tries again', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(requeueError),
          });
        });
    },
  },

  // Drop embedding status rows whose document chunk or embedding profile no
  // longer exists (#624), so each profile's counts describe live entities.
  // Fire-and-forget: two id reads and a delete, never blocking readiness.
  {
    id: 'prune-embedding-status',
    roles: SERVER,
    needs: ['reconcile-embedding-dimensions'],
    onError: warn('Failed to import the embedding status prune'),
    async run() {
      const { pruneEmbeddingStatus } = await import('@/lib/embedding/prune-embedding-status');
      void inBackground('prune-embedding-status', pruneEmbeddingStatus);
    },
  },

  // Refit a Built-in (TF-IDF) vocabulary that is due. The dimension pass
  // above skips BUILTIN defaults; their width is the fitted vocabulary's.
  // Refit when there is no vocabulary, when it was fitted before the BUILTIN
  // path stopped embedding anchor lines, or when the corpus has drifted
  // (builtin-tfidf-memory-tuning §6). Fire-and-forget; a no-op on neural
  // defaults and current vocabularies.
  {
    id: 'builtin-refit-check',
    roles: SERVER,
    needs: ['reconcile-embedding-dimensions'],
    onError: warn('Failed to import the TF-IDF refit check'),
    async run() {
      const { checkBuiltinRefit } = await import('@/lib/embedding/builtin-refit-policy');
      void inBackground('builtin-refit-check', checkBuiltinRefit);
    },
  },

  // Rewrite the vault files that mirror each character's memory digests, once
  // per instance: from 4.13 to 4.20 maintenance saved digests without writing
  // them, and before 5.1 an import left them naming ids nobody has. After the
  // vault backfill has settled, because the files go into the vaults, and after
  // the job processor, because a rewritten file queues its embedding.
  // Fire-and-forget, and not held by the UI gate: only memory
  // extraction reads these files. Two settings reads once it has been done and
  // no file is owed since a digest changed.
  {
    id: 'rewrite-commonplace-mirrors',
    roles: SERVER,
    needs: ['character-vault-backfill', 'schedulers-and-watchers'],
    onError: warn('Failed to import the Commonplace mirror rewrite'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { rewriteCommonplaceMirrorsOnce } = await import('@/lib/startup/rewrite-commonplace-mirrors');
      void Promise.allSettled([ctx.vaultBackfillSettled])
        .then(() => inBackground('rewrite-commonplace-mirrors', rewriteCommonplaceMirrorsOnce))
        .catch((rewriteError) => {
          logger.warn('Commonplace mirror rewrite failed; it runs again next boot', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(rewriteError),
          });
        });
    },
  },

  // Take what is gone out of the stores that took no write when it was to go: the copy
  // of a deleted or withdrawn chat summary, the id of a deleted tag or project. After
  // the job processor and the vault backfill, as the phase above. Fire-and-forget: one
  // settings read when nothing is owed.
  {
    id: 'settle-owed-removals',
    roles: SERVER,
    needs: ['character-vault-backfill', 'schedulers-and-watchers'],
    onError: warn('Failed to import the settling of owed removals'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { settleOwedRemovals } = await import('@/lib/file-storage/settle-removals');
      void Promise.allSettled([ctx.vaultBackfillSettled])
        .then(() => inBackground('settle-owed-removals', settleOwedRemovals))
        .catch((settleError) => {
          logger.warn('Settling the owed removals failed; it runs again next boot', {
            context: SERVER_STARTUP_LOG_CONTEXT,
            error: getErrorMessage(settleError),
          });
        });
    },
  },

  // Give memories that a wake before 5.1 stripped their chat, project, subject
  // and dates back from the archive bundles still on disk, once per instance.
  // After the migrations and the file store. Fire-and-forget, and not held by the
  // UI gate: every bundle has to be decrypted. One settings read once it is done.
  {
    id: 'repair-woken-memories',
    roles: SERVER,
    needs: ['file-storage', 'run-migrations'],
    onError: warn('Failed to import the repair of woken memories'),
    async run(ctx) {
      const { logger } = booted(ctx);
      const { repairWokenMemoriesOnce } = await import('@/lib/startup/repair-woken-memories');
      inBackground('repair-woken-memories', repairWokenMemoriesOnce).catch((repairError) => {
        logger.warn('The repair of woken memories failed; it runs again next boot', {
          context: SERVER_STARTUP_LOG_CONTEXT,
          error: getErrorMessage(repairError),
        });
      });
    },
  },

  // Mark start-up complete. `markReady()` falls between the state phase and
  // the label, so both stay in `run`.
  {
    id: 'mark-ready',
    roles: SERVER,
    needs: ['reconcile-embedding-dimensions'],
    onError: 'fail-startup',
    async run(ctx) {
      const { logger, startupState, startupProgress } = booted(ctx);
      startupState.setPhase('complete');
      startupState.markReady();
      startupProgress.setCurrent('subsystem:ready');

      logger.info('All services initialized successfully', {
        context: SERVER_STARTUP_LOG_CONTEXT,
        migrationsComplete: startupState.areMigrationsComplete(),
      });
    },
  },

  // Track background settling (UI gate only). The server is `isReady` and
  // serving now, but the vault backfill chain (`character-vault-backfill`),
  // the database-store scan (`mount-point-scan`) and the file-reference
  // settle (`settle-legacy-file-references`) may still be running. Until they
  // settle, server-rendered pages (the home dashboard especially) can read
  // empty/partial data and look like total data loss. Flip a UI-only
  // `backgroundSettled` flag once they finish so the startup gate can hold
  // the progress screen until then and refresh server-rendered content on
  // release. Bounded by a cap so a hung job can't wedge the gate forever;
  // this never gates request handling (that's `isReady`).
  {
    id: 'track-background-settling',
    roles: SERVER,
    needs: ['character-vault-backfill', 'mount-point-scan', 'settle-legacy-file-references'],
    onError: 'fail-startup',
    async run(ctx) {
      const { startupState } = booted(ctx);
      const SETTLE_CAP_MS = 5 * 60_000;
      void Promise.race([
        Promise.allSettled([ctx.vaultBackfillSettled, ctx.mountScanSettled, ctx.fileReferencesSettled]),
        new Promise((resolve) => setTimeout(resolve, SETTLE_CAP_MS)),
      ]).then(() => {
        if (!startupState.isBackgroundSettled()) {
          startupState.markBackgroundSettled();
        }
      });
    },
  },
];
