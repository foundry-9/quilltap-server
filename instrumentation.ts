/**
 * Next.js Instrumentation
 *
 * This file is automatically run by Next.js on server startup.
 * We use it to:
 * 1. Run migrations FIRST - before any requests can be served
 * 2. Seed initial data (on first startup)
 * 3. Initialize the plugin system
 * 4. Initialize file storage
 *
 * CRITICAL: Migrations MUST complete successfully before the server accepts requests.
 * If migrations fail, the process exits with code 1 to prevent serving stale data.
 *
 * @see https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 */

/**
 * Leave after a start-up failure that must not serve: the process lifecycle's
 * tear-down-and-exit. The teardown it runs is the backend's (its databases,
 * then the instance lock) once the backend has connected, and before that the
 * provisional one start-up registered when it claimed the lock (the migration
 * connection, then the lock: `lib/startup/startup-teardown.ts`).
 *
 * Node only, like everything `register` does. Next also compiles this file for
 * the Edge runtime, and only code behind the `NEXT_RUNTIME === 'nodejs'` test
 * is dropped from that build: outside it, these imports drag better-sqlite3
 * into the Edge bundle, which fails to build and turns every page into a 500.
 */
async function exitAfterFailedStartup(reason: string): Promise<never> {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    try {
      const { tearDownAndExit } = await import('./lib/process-lifecycle');
      tearDownAndExit(reason);
    } catch (teardownError) {
      // Only an import that failed reaches here; tearDownAndExit never throws.
      console.error(
        '[startup] teardown before exit failed:',
        teardownError instanceof Error ? teardownError.message : String(teardownError),
      );
    }
    process.exit(1);
  }
  throw new Error(`Start-up failed (${reason}) outside the Node.js runtime`);
}

export async function register() {
  // Only run in Node.js runtime (not Edge Runtime)
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Each block below starts with a debug line naming it: the start-up trace.
    const { startupTrace } = await import('./lib/startup/startup-trace');

    // ================================================================
    // PHASE -1: Pre-materialize cloud-evicted data files
    // ================================================================
    // Instances stored in a cloud-synced folder (iCloud Drive, etc.) can have
    // their database files evicted to dataless placeholders. Opening one before
    // the provider rehydrates it yields "file is not a database" / partial reads
    // that wedge startup. Force the top-level data/ files to download BEFORE
    // anything — even the .dbkey below — reads them. Best-effort and bounded:
    // it never throws and a stalled download trips a stall guard rather than
    // hanging the boot. The logger isn't imported yet, so failures go to the
    // console; the existing retry-next-restart path is the backstop.
    startupTrace('materialize-cloud-files');
    if (process.env.SKIP_ENV_VALIDATION !== 'true' &&
        process.env.NEXT_PHASE !== 'phase-production-build') {
      try {
        const { materializeDataDirFiles } = await import('./lib/startup/materialize-cloud-files');
        await materializeDataDirFiles();
      } catch (err) {
        console.warn(
          '[startup] cloud-file pre-materialization failed (continuing):',
          err instanceof Error ? err.message : String(err),
        );
      }
    }

    // ================================================================
    // PHASE -0.5a: Database Key Provisioning (before env validation)
    // ================================================================
    // Must run before logger/env imports since those now allow optional pepper.
    // Uses standalone migration logger and file-based .dbkey system.
    startupTrace('provision-db-key');
    let dbKeyState: string = 'needs-setup';
    if (process.env.SKIP_ENV_VALIDATION !== 'true' &&
        process.env.NEXT_PHASE !== 'phase-production-build') {
      const { provisionDbKey } = await import('./lib/startup/dbkey');
      dbKeyState = await provisionDbKey();

      // If dbkey returned needs-setup, check if there's an old pepper_vault
      // table in the plaintext DB that we can extract from
      if (dbKeyState === 'needs-setup') {
        try {
          const { getSQLiteDatabasePath } = await import('./lib/paths');
          const fs = await import('fs');
          const dbPath = getSQLiteDatabasePath();

          if (fs.default.existsSync(dbPath)) {
            // Try to extract pepper from old pepper_vault using legacy system
            const { provisionPepper } = await import('./lib/startup/pepper-vault');
            const legacyState = await provisionPepper();

            if (legacyState === 'resolved' || legacyState === 'needs-vault-storage') {
              // Successfully extracted pepper from old vault — write .dbkey file
              const { storeEnvPepperInDbKey, getDbKeyState, overrideDbKeyState } = await import('./lib/startup/dbkey');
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
    }

    startupTrace('boot-progress');
    // Use dynamic import for logger to avoid Edge Runtime issues
    const { logger } = await import('./lib/logger');
    const { startupState } = await import('./lib/startup/startup-state');
    const { startupProgress } = await import('./lib/startup/progress');

    // No plugin module loads in this process until this start-up has run its
    // database migrations (cleared after PHASE 1.1). Set on every run: after an
    // unlock this function runs again while the server already answers
    // requests, and the theme routes reach the plugin loader. A start-up that
    // stops before then (the version guard, an instance lock conflict, an
    // error thrown before the migrations finish) leaves it set, so such an
    // instance serves themes only. Failed migrations stop the process.
    startupState.markStartupMigrationsPending();

    startupProgress.setCurrent('subsystem:booting');

    // Transfer pepper state from global to startupState
    if ((global as any).__quilltapPepperState) {
      startupState.setPepperState((global as any).__quilltapPepperState);
    }

    // If in locked mode, stop here and wait for passphrase via unlock endpoint
    startupTrace('locked-mode-gate', logger);
    if (startupState.isLockedMode()) {
      startupState.setPhase('locked');
      startupProgress.setCurrent('subsystem:locked');
      logger.info('Server entering locked mode — passphrase required to proceed', {
        context: 'instrumentation.register',
        dbKeyState: startupState.getPepperState(),
      });
      return;
    }

    logger.info('Server starting - initializing services', {
      context: 'instrumentation.register',
      runtime: process.env.NEXT_RUNTIME,
      nodeVersion: process.version,
    });

    // ================================================================
    // PHASE -1: Enforce Single User Mode (before anything else)
    // ================================================================
    // This check MUST happen before any other initialization to prevent
    // starting with unsupported authentication configuration.
    startupTrace('enforce-single-user', logger);
    const { enforceSingleUserMode } = await import('./lib/startup/enforce-single-user');
    enforceSingleUserMode();

    try {
      // ================================================================
      // PHASE -0.9: Refuse retired database path variables (#405)
      // ================================================================
      // The per-file database path variables (lib/database/config.ts) no
      // longer move a database; QUILLTAP_DATA_DIR moves the instance. One
      // that points elsewhere would have this boot create and migrate an
      // empty database in the data directory, so stop before anything opens a
      // database file. The thrown error reaches the startup screen through
      // the catch at the bottom.
      startupTrace('refuse-retired-db-paths', logger);
      const { assertNoRetiredDatabasePathOverrides } = await import('./lib/database/config');
      assertNoRetiredDatabasePathOverrides();

      // ================================================================
      // PHASE 0: Migrate Legacy Data Files (before any database access)
      // ================================================================
      // This MUST happen before database initialization to copy the actual database
      startupTrace('ensure-data-directories', logger);
      const {
        ensureDataDirectoriesExist,
        getPlatform,
        getBaseDataDirWithSource,
        getDataDir,
        getFilesDir,
        getLegacyPaths,
        hasMigrationMarker,
        createMigrationMarker,
      } = await import('./lib/paths');
      const fs = await import('fs');
      const path = await import('path');

      const platform = getPlatform();
      const baseDirInfo = getBaseDataDirWithSource();
      const baseDir = baseDirInfo.path;

      logger.info('Quilltap data directory configuration', {
        context: 'instrumentation.register',
        baseDir,
        source: baseDirInfo.source,
        sourceDescription: baseDirInfo.sourceDescription,
        platform,
      });

      logger.info('Phase 0: Ensuring data directories exist', {
        context: 'instrumentation.register',
        platform,
        baseDir,
      });

      // Create directories first
      ensureDataDirectoriesExist();

      // Take the instance lock before anything copies, converts, guards or
      // migrates a database file. Another instance holding it stops start-up
      // here with the server left up, so the "Database In Use" screen can say
      // who; the migration layer and the backend re-claim the same lock later.
      // Once claimed, a stop signal or a failure before the backend connects
      // still closes the migration connection and releases the lock: start-up
      // registers a provisional teardown the backend replaces.
      startupTrace('claim-instance-lock', logger);
      {
        const { claimInstanceLockForStartup } = await import('./lib/startup/instance-lock-conflict');
        if (!(await claimInstanceLockForStartup())) {
          // The conflict is recorded (phase 'failed'); keep the server alive
          // for the lock-conflict screen, as the version guard does.
          return;
        }
        const { registerStartupTeardown } = await import('./lib/startup/startup-teardown');
        registerStartupTeardown();
      }

      // On macOS/Windows, check if we need to copy legacy data BEFORE database init
      startupTrace('copy-legacy-data', logger);
      if (platform === 'darwin' || platform === 'win32') {
        const legacy = getLegacyPaths();
        const newDataDir = getDataDir();
        const newFilesDir = getFilesDir();
        const homeDir = process.env.HOME || process.env.USERPROFILE || '';
        const legacyBase = path.default.join(homeDir, '.quilltap');

        // Only migrate if paths are different
        if (path.default.resolve(baseDir) !== path.default.resolve(legacyBase)) {
          // Check for legacy database at ~/.quilltap/data/quilltap.db
          const legacyDbPath = path.default.join(legacy.homeDataDir, 'quilltap.db');
          const newDbPath = path.default.join(newDataDir, 'quilltap.db');

          if (fs.default.existsSync(legacyDbPath) && !hasMigrationMarker(legacy.homeDataDir)) {
            // Check if new database doesn't exist OR is much smaller (empty)
            let shouldCopy = !fs.default.existsSync(newDbPath);
            if (!shouldCopy) {
              const legacySize = fs.default.statSync(legacyDbPath).size;
              const newSize = fs.default.statSync(newDbPath).size;
              // If new file is less than 10% the size of old, it's probably empty
              shouldCopy = newSize < legacySize * 0.1;
            }

            if (shouldCopy) {
              logger.info('Copying legacy database to new location', {
                context: 'instrumentation.register',
                from: legacyDbPath,
                to: newDbPath,
              });

              try {
                fs.default.copyFileSync(legacyDbPath, newDbPath);
                // Also copy WAL files if they exist
                const walPath = legacyDbPath + '-wal';
                const shmPath = legacyDbPath + '-shm';
                if (fs.default.existsSync(walPath)) {
                  fs.default.copyFileSync(walPath, newDbPath + '-wal');
                }
                if (fs.default.existsSync(shmPath)) {
                  fs.default.copyFileSync(shmPath, newDbPath + '-shm');
                }
                createMigrationMarker(legacy.homeDataDir, newDataDir);
                logger.info('Legacy database copied successfully', {
                  context: 'instrumentation.register',
                });
              } catch (err) {
                logger.error('Failed to copy legacy database', {
                  context: 'instrumentation.register',
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }
          }

          // Check for legacy files at ~/.quilltap/files
          if (fs.default.existsSync(legacy.filesDir) && !hasMigrationMarker(legacy.filesDir)) {
            const files = fs.default.readdirSync(legacy.filesDir);
            if (files.length > 0 && files.some(f => f !== '.MIGRATED')) {
              logger.info('Copying legacy files to new location', {
                context: 'instrumentation.register',
                from: legacy.filesDir,
                to: newFilesDir,
              });

              try {
                // Copy files recursively
                const copyRecursive = (src: string, dest: string) => {
                  const entries = fs.default.readdirSync(src, { withFileTypes: true });
                  for (const entry of entries) {
                    if (entry.name === '.MIGRATED') continue;
                    const srcPath = path.default.join(src, entry.name);
                    const destPath = path.default.join(dest, entry.name);
                    if (entry.isDirectory()) {
                      if (!fs.default.existsSync(destPath)) {
                        fs.default.mkdirSync(destPath, { recursive: true });
                      }
                      copyRecursive(srcPath, destPath);
                    } else if (!fs.default.existsSync(destPath)) {
                      fs.default.copyFileSync(srcPath, destPath);
                    }
                  }
                };
                copyRecursive(legacy.filesDir, newFilesDir);
                createMigrationMarker(legacy.filesDir, newFilesDir);
                logger.info('Legacy files copied successfully', {
                  context: 'instrumentation.register',
                });
              } catch (err) {
                logger.error('Failed to copy legacy files', {
                  context: 'instrumentation.register',
                  error: err instanceof Error ? err.message : String(err),
                });
              }
            }
          }
        }
      }

      // ================================================================
      // PHASE -0.5b: DB Encryption Conversion (plaintext → SQLCipher)
      // ================================================================
      // Only runs if: pepper is resolved + DB file exists + DB is plaintext
      startupTrace('encrypt-databases', logger);
      if (startupState.isPepperResolved() && process.env.ENCRYPTION_MASTER_PEPPER) {
        // Close any existing database connections before encryption conversion.
        // During deferred startup (after passphrase unlock), the pepper-vault
        // provisioning or other code may have left connections open.
        try {
          const { closeSQLite } = await import('./migrations/lib/database-utils');
          closeSQLite();
        } catch { /* ignore — module may not be loaded yet */ }

        const { getSQLiteDatabasePath, getLLMLogsDatabasePath, getMountIndexDatabasePath } = await import('./lib/paths');
        const { getDatabaseEncryptionState } = await import('./lib/startup/db-encryption-state');
        const { convertDatabaseToEncrypted } = await import('./lib/startup/db-encryption-converter');
        const fsMod = await import('fs');

        const mainDbPath = getSQLiteDatabasePath();
        const llmLogsDbPath = getLLMLogsDatabasePath();
        const mountIndexDbPath = getMountIndexDatabasePath();
        const pepper = process.env.ENCRYPTION_MASTER_PEPPER;

        // Remove the copies an earlier start kept from before encryption,
        // once each database opens encrypted with the key. Before the
        // conversions, so a copy made this start survives until the next.
        {
          const { sweepPreEncryptionBackup } = await import('./lib/startup/db-encryption-converter');
          for (const dbPath of [mainDbPath, llmLogsDbPath, mountIndexDbPath]) {
            const outcome = sweepPreEncryptionBackup(dbPath, pepper);
            logger.debug('Phase -0.5b: pre-encryption copy sweep', {
              context: 'instrumentation.register',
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
              context: 'instrumentation.register',
              dbPath: mainDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting main database to encrypted format', {
              context: 'instrumentation.register',
              dbPath: mainDbPath,
            });

            try {
              convertDatabaseToEncrypted(mainDbPath, pepper);
              logger.info('Main database encryption conversion complete', {
                context: 'instrumentation.register',
              });
            } catch (convErr) {
              logger.error('Main database encryption conversion FAILED', {
                context: 'instrumentation.register',
                error: convErr instanceof Error ? convErr.message : String(convErr),
              });
              // Fatal — can't proceed with inconsistent encryption state
              await exitAfterFailedStartup('main database encryption conversion failed');
            }
          }
        }

        // Convert LLM logs database if it exists and is plaintext
        if (fsMod.default.existsSync(llmLogsDbPath)) {
          const state = getDatabaseEncryptionState(llmLogsDbPath);
          if (state === 'unknown') {
            logger.warn('Skipping LLM logs encryption check — header read failed; will retry on next restart', {
              context: 'instrumentation.register',
              dbPath: llmLogsDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting LLM logs database to encrypted format', {
              context: 'instrumentation.register',
              dbPath: llmLogsDbPath,
            });

            try {
              convertDatabaseToEncrypted(llmLogsDbPath, pepper);
              logger.info('LLM logs database encryption conversion complete', {
                context: 'instrumentation.register',
              });
            } catch (convErr) {
              logger.warn('LLM logs database encryption conversion failed — continuing', {
                context: 'instrumentation.register',
                error: convErr instanceof Error ? convErr.message : String(convErr),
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
              context: 'instrumentation.register',
              dbPath: mountIndexDbPath,
            });
          } else if (state === 'plaintext') {
            logger.info('Phase -0.5b: Converting mount index database to encrypted format', {
              context: 'instrumentation.register',
              dbPath: mountIndexDbPath,
            });

            try {
              convertDatabaseToEncrypted(mountIndexDbPath, pepper);
              logger.info('Mount index database encryption conversion complete', {
                context: 'instrumentation.register',
              });
            } catch (convErr) {
              logger.warn('Mount index database encryption conversion failed — continuing', {
                context: 'instrumentation.register',
                error: convErr instanceof Error ? convErr.message : String(convErr),
              });
              // Non-fatal for mount index — it can be rebuilt
            }
          }
        }
      }

      // ================================================================
      // PHASE 0.5: Version Guard (before migrations)
      // ================================================================
      // Prevents an older app version from running against a database
      // that was touched by a newer version (which could have run
      // schema-altering migrations).
      startupTrace('version-guard', logger);
      {
        const { checkVersionGuard } = await import('./lib/startup/version-guard');
        const versionGuardResult = await checkVersionGuard();

        if (versionGuardResult.blocked) {
          logger.error('Version guard: database was modified by a newer Quilltap version', {
            context: 'instrumentation.register',
            currentVersion: versionGuardResult.currentVersion,
            highestVersion: versionGuardResult.highestVersion,
          });
          startupState.setVersionGuardBlock({
            currentVersion: versionGuardResult.currentVersion,
            highestVersion: versionGuardResult.highestVersion,
          });
          // Keep server alive for Electron UI but block all data access
          return;
        }
      }

      // ================================================================
      // PHASE 0.75: Daily backup + optimize (before migrations)
      // ================================================================
      // First launch of each local day: back up (24 h gated, as ever), then
      // VACUUM / ANALYZE / PRAGMA optimize all three databases, exactly as
      // `quilltap db optimize` does. Never fatal.
      startupTrace('daily-db-optimize', logger);
      try {
        const { runDailyDbOptimize } = await import('./lib/startup/daily-db-optimize');
        await runDailyDbOptimize();
      } catch (optimizeErr) {
        logger.error('Daily database optimize failed — continuing startup', {
          context: 'instrumentation.register',
          error: optimizeErr instanceof Error ? optimizeErr.message : String(optimizeErr),
        });
      }

      // ================================================================
      // PHASE 1: Run Migrations FIRST - before anything else
      // ================================================================
      // This ensures data compatibility before any API requests
      startupTrace('run-migrations', logger);
      startupState.setPhase('migrations');
      startupProgress.setCurrent('subsystem:migrations:start');

      const { MigrationRunner } = await import('./migrations');
      const migrationRunner = new MigrationRunner();

      logger.info('Running startup migrations', {
        context: 'instrumentation.register',
      });

      const migrationResult = await migrationRunner.runMigrations();

      if (!migrationResult.success) {
        logger.error('Migrations failed - cannot start server', {
          context: 'instrumentation.register',
          failedMigrations: migrationResult.failed,
          error: migrationResult.error,
          migrationsRun: migrationResult.migrationsRun,
          migrationsSkipped: migrationResult.migrationsSkipped,
        });
        // Exit with code 1 to prevent container from starting with incompatible data
        await exitAfterFailedStartup('migrations failed');
      }

      logger.info('Migrations completed successfully', {
        context: 'instrumentation.register',
        migrationsRun: migrationResult.migrationsRun,
        migrationsSkipped: migrationResult.migrationsSkipped,
        deferred: migrationResult.deferred,
        totalDurationMs: migrationResult.totalDurationMs,
      });

      // Mark migrations as complete
      startupState.markMigrationsComplete();
      startupProgress.publish({ rawLabel: 'subsystem:migrations:complete', detail: `${migrationResult.migrationsRun} migrations run, ${migrationResult.migrationsSkipped} already current` });

      // Store current version in instance_settings so future older versions
      // know not to touch this database
      {
        const { storeCurrentVersion } = await import('./lib/startup/version-guard');
        await storeCurrentVersion();
      }

      // Clean up migration runner's database connection
      await migrationRunner.cleanup();

      // ================================================================
      // PHASE 1.1: Auto-repair TEXT embeddings
      // ================================================================
      // Hot-reloads can cause embeddings to be written as JSON text instead
      // of Float32 BLOBs. This converts any TEXT embeddings back to BLOBs.
      startupTrace('repair-text-embeddings', logger);
      try {
        const { repairTextEmbeddings } = await import('./lib/startup/repair-text-embeddings');
        await repairTextEmbeddings();
      } catch (repairError) {
        // Non-fatal — don't block startup
        logger.warn('TEXT embedding repair failed, continuing startup', {
          context: 'instrumentation.register',
          error: repairError instanceof Error ? repairError.message : String(repairError),
        });
      }

      // The database is migrated: the saved plugin on/off choices can be read,
      // and the plugin loader may load plugin modules from here on.
      startupTrace('mark-migrations-settled', logger);
      startupState.markStartupMigrationsSettled();

      // ================================================================
      // PHASE 1.5: Check npm-installed plugins for updates
      // ================================================================
      // Startup only checks and says so; it installs nothing (the user
      // upgrades from Settings > Plugins > Upgrades). The check waits for the
      // plugin load below, runs in the background without holding startup,
      // and only when an npm-installed plugin exists.
      startupTrace('plugin-updates', logger);
      startupState.setPhase('plugin-updates');
      startupProgress.setCurrent('subsystem:plugin-updates:start', { prettyLabel: 'Polishing the plugin brass' });
      startupState.markPluginUpdateCheckStarted();

      void (async () => {
        try {
          // Waits for the plugin load (the same one PHASE 2 runs: initializePlugins
          // is idempotent, so this never loads twice).
          const { initializePlugins: awaitPluginLoad } = await import('./lib/startup/plugin-initialization');
          await awaitPluginLoad();

          const { getInstalledPlugins } = await import('./lib/plugins/installer');
          const npmPlugins = await getInstalledPlugins('site');
          if (npmPlugins.length === 0) {
            logger.debug('No npm-installed plugins; skipping the update check', {
              context: 'instrumentation.register',
            });
            startupState.clearPluginUpdateCheckPending();
            return;
          }

          const { checkForUpdates, summarizeUpdateCheck } = await import('./lib/plugins/version-checker');
          const check = summarizeUpdateCheck(await checkForUpdates());
          startupState.setPluginUpdateCheck(check);

          logger.info('Plugin update check complete', {
            context: 'instrumentation.register',
            checked: npmPlugins.length,
            available: check.available.map(u => `${u.packageName}@${u.currentVersion} -> ${u.latestVersion}`),
            needsNewerQuilltap: check.needsNewerQuilltap.map(u => `${u.packageName}@${u.latestVersion} (${u.needsQuilltapVersion})`),
          });
        } catch (pluginUpdateError) {
          startupState.clearPluginUpdateCheckPending();
          logger.warn('Plugin update check failed; nothing was changed', {
            context: 'instrumentation.register',
            error: pluginUpdateError instanceof Error ? pluginUpdateError.message : String(pluginUpdateError),
          });
        }
      })();

      // ================================================================
      // PHASE 2: Initialize Plugins (MongoDB support removed)
      // ================================================================
      startupTrace('initialize-plugins', logger);
      const { initializePlugins } = await import('./lib/startup/plugin-initialization');
      startupState.setPhase('plugins');
      startupProgress.setCurrent('subsystem:plugins:start');
      const result = await initializePlugins();

      if (result.success) {
        logger.info('Plugin system initialized successfully', {
          context: 'instrumentation.register',
          total: result.stats.total,
          enabled: result.stats.enabled,
          disabled: result.stats.disabled,
          errors: result.stats.errors,
        });
      } else {
        logger.error('Plugin system initialization failed', {
          context: 'instrumentation.register',
          stats: result.stats,
          errors: result.errors,
        });
      }

      // ================================================================
      // PHASE 3: Initialize File Storage
      // ================================================================
      startupTrace('file-storage', logger);
      const { fileStorageManager } = await import('./lib/file-storage/manager');
      startupState.setPhase('file-storage');
      startupProgress.setCurrent('subsystem:file-storage:start');
      if (!fileStorageManager.isInitialized()) {
        await fileStorageManager.initialize();
      }

      // ================================================================
      // PHASE 3.1: Verify structural tables (bug 176)
      // ================================================================
      // Ledgered migrations are never asked again, so this is the one boot
      // step that looks at the mount-index and help-chunks tables. Damage is
      // logged and reported by /api/health; it does not stop the boot.
      startupTrace('verify-structural-tables', logger);
      try {
        const { verifyStructuralTables } = await import('./lib/startup/verify-structural-tables');
        await verifyStructuralTables();
      } catch (verifyError) {
        logger.warn('Structural table check could not run, continuing startup', {
          context: 'instrumentation.register',
          error: verifyError instanceof Error ? verifyError.message : String(verifyError),
        });
      }

      // ================================================================
      // PHASE 3.12: Clear interrupted document store work
      // ================================================================
      // A conversion or scan that a previous run did not live to finish left
      // its "in progress" mark behind. Clear those before anything reads them,
      // and before anything writes: every writer refuses a store marked as
      // mid-conversion (#424), so the seeding and backfills below would be
      // turned away from a store nothing is converting.
      startupTrace('settle-interrupted-store-work', logger);
      try {
        const { settleInterruptedStoreWork } = await import('./lib/mount-index/store-admin');
        await settleInterruptedStoreWork();
      } catch (settleError) {
        logger.warn('Could not clear interrupted document store work, continuing startup', {
          context: 'instrumentation.register',
          error: settleError instanceof Error ? settleError.message : String(settleError),
        });
      }

      // ================================================================
      // PHASE 3.15: Seed Initial Data (first startup only)
      // ================================================================
      // Seeds default character(s) when database is empty. Runs after file
      // storage and the structural-table check (3.1), which creates every
      // mount-index table: seeding before them left the sample characters as
      // bare rows whose vault writes failed (no doc_mount_files yet).
      startupTrace('seed-initial-data', logger);
      startupState.setPhase('seeding');
      startupProgress.setCurrent('subsystem:seeding');

      try {
        const { seedInitialData } = await import('./lib/startup/seed-initial-data');
        await seedInitialData();
      } catch (seedError) {
        // Seeding failure should not block startup
        logger.warn('Error during initial data seeding, continuing startup', {
          context: 'instrumentation.register',
          error: seedError instanceof Error ? seedError.message : String(seedError),
        });
      }

      // ================================================================
      // PHASE 3.25: Filesystem Reconciliation (after file storage init)
      // ================================================================
      startupTrace('reconcile-filesystem', logger);
      try {
        const { reconcileFilesystem } = await import('./lib/file-storage/reconciliation');
        await reconcileFilesystem();
      } catch (reconcileError) {
        logger.warn('Error during filesystem reconciliation, continuing startup', {
          context: 'instrumentation.register',
          error: reconcileError instanceof Error ? reconcileError.message : String(reconcileError),
        });
      }

      // ================================================================
      // PHASE 3.2: Character Vault Backfill (fire-and-forget)
      // ================================================================
      // For every Character that isn't already linked to a character
      // document store, create a database-backed vault, scaffold the
      // preset structure, and populate it with the character's current
      // data. Idempotent — linked characters are skipped.
      //
      // Runs asynchronously so the sync SQLCipher writes (hundreds to
      // thousands, depending on character count and prompt/scenario
      // density) don't stall the event loop during startup. New vaults
      // will be picked up on the next mount-point scan pass.
      // Promises for the two fire-and-forget background backfills below. They
      // finish well after the server is `isReady`, so the UI startup gate
      // holds the progress screen until both settle (see markBackgroundSettled
      // after Phase 4). Default to resolved so an import failure can't wedge
      // the gate.
      startupTrace('character-vault-backfill', logger);
      let vaultBackfillSettled: Promise<unknown> = Promise.resolve();
      let mountScanSettled: Promise<unknown> = Promise.resolve();

      try {
        const { backfillCharacterVaults } = await import('./lib/startup/backfill-character-vaults');
        vaultBackfillSettled = backfillCharacterVaults()
          .then(async () => {
            // Store names: one case-insensitive namespace, each live vault
            // named after its character, every unlinked vault retired to
            // "<Name> Version <timestamp> Store". After the backfill, so a
            // vault awaiting adoption is adopted before it could be retired.
            // A no-op when the instance already conforms.
            const { reconcileStoreNames } = await import(
              './lib/mount-index/reconcile-store-names'
            );
            await reconcileStoreNames('boot');

            // Open-document rows name their store by id. Rows written before
            // that (by name) are pointed at the id here, once, so renaming a
            // store cannot orphan them. A no-op when every row holds an id.
            try {
              const { reconcileChatDocumentStores } = await import(
                './lib/chat-documents/store-ref'
              );
              await reconcileChatDocumentStores('boot');
            } catch (error) {
              logger.warn('Chat-document store reconcile failed at boot; rows still open by name', {
                error: error instanceof Error ? error.message : String(error),
              });
            }

            // Chained after backfill so newly created vaults (already in the
            // new shape) aren't visited a second time for no reason.
            const { migrateVaultPhysicalFiles } = await import(
              './lib/startup/migrate-vault-physical-files'
            );
            await migrateVaultPhysicalFiles();

            // One-time projection of every linked vault's wardrobe into the
            // Wardrobe/<title>.md + Outfits/<name>.md folder layout, deleting
            // the legacy wardrobe.json on the way out. Gated by an
            // instance_settings flag so steady-state startups no-op.
            const { refreshVaultWardrobe } = await import(
              './lib/startup/refresh-vault-wardrobe'
            );
            await refreshVaultWardrobe();

            // Wardrobe vault cutover for shared items: move the legacy
            // `characterId = null` archetype rows into the Quilltap General
            // mount's Wardrobe/ folder and drop them from the DB. Must run
            // here (post mount-index init), not as a migration. Idempotent.
            const { moveSharedWardrobeToGeneral } = await import(
              './lib/startup/move-shared-wardrobe-to-general'
            );
            await moveSharedWardrobeToGeneral();

            // Conversation summary files are named (and their frontmatter
            // title stamped) from the chat's title at the last fold; chats are
            // retitled between folds. Rename each to its chat's current title,
            // matched by the frontmatter conversationId. No-op when they agree.
            const { syncConversationSummaryTitles } = await import(
              './lib/startup/sync-conversation-summary-titles'
            );
            await syncConversationSummaryTitles();

            // One-time scan that enqueues a head-and-shoulders portrait-prompt
            // backfill job for every character that has appearance text but no
            // `headAndShouldersPrompt` yet (avatars prefer that variant). Jobs
            // are enqueued (never run inline) so a large library can't block
            // startup; gated by an instance_settings flag. Runs last so every
            // character already has a vault to write the result back into.
            const { enqueueHeadShouldersBackfill } = await import(
              './lib/startup/enqueue-headshoulders-backfill'
            );
            await enqueueHeadShouldersBackfill();
          })
          .catch((backfillError) => {
            logger.warn('Error during character vault backfill or physical-file migration', {
              context: 'instrumentation.register',
              error: backfillError instanceof Error ? backfillError.message : String(backfillError),
            });
          });
      } catch (backfillImportError) {
        logger.warn('Failed to import character vault backfill module', {
          context: 'instrumentation.register',
          error: backfillImportError instanceof Error ? backfillImportError.message : String(backfillImportError),
        });
      }

      // ================================================================
      // PHASE 3.3: Document Mount Point Scan (after filesystem ready)
      // ================================================================
      // Fire-and-forget: scan runs asynchronously so large vaults don't
      // block server startup. Embedding jobs are enqueued during scan
      // and processed by the background job processor after Phase 3.5.
      //
      // Two passes. The database-backed stores (vaults, project and group
      // stores, General) are what server-rendered pages read, so the startup
      // gate waits for them. Folders on disk scan afterwards, outside the
      // gate: their scan time is bounded only by the folder, and a store
      // pointed at an iCloud-synced ~/Documents once held the gate for its
      // whole five-minute cap.
      startupTrace('mount-point-scan', logger);
      try {
        const { scanAllMountPoints } = await import('./lib/mount-index/scan-runner');
        mountScanSettled = scanAllMountPoints({ only: 'database' })
          .catch((scanError) => {
            logger.warn('Document mount point scan failed', {
              context: 'instrumentation.register',
              error: scanError instanceof Error ? scanError.message : String(scanError),
            });
          })
          // Uploads stored before bug 260 carry no extracted text; give them
          // what new uploads get at ingest. A no-op once they all have it.
          .then(async () => {
            const { backfillUploadBlobText } = await import('./lib/startup/backfill-upload-blob-text');
            await backfillUploadBlobText();
          })
          .catch((backfillError) => {
            logger.warn('Uploaded-blob text backfill could not start', {
              context: 'instrumentation.register',
              error: backfillError instanceof Error ? backfillError.message : String(backfillError),
            });
          });

        // Not part of mountScanSettled: the gate releases without it.
        void mountScanSettled
          .then(() => scanAllMountPoints({ only: 'filesystem', reportStartupProgress: false }))
          .catch((scanError) => {
            logger.warn('Filesystem document store scan failed', {
              context: 'instrumentation.register',
              error: scanError instanceof Error ? scanError.message : String(scanError),
            });
          });
      } catch (mountScanError) {
        logger.warn('Error initializing document mount point scanner, continuing startup', {
          context: 'instrumentation.register',
          error: mountScanError instanceof Error ? mountScanError.message : String(mountScanError),
        });
      }

      // ================================================================
      // PHASE 3.3b: Reap orphaned doc-store children (Bug 9)
      // ================================================================
      // Sweep links/folders/documents whose mount point no longer exists —
      // orphans a pre-fix non-atomic store delete (or a hand-built index) left
      // behind. Read connections keep FKs off, so these sit silent until a
      // backup carries them into a restore that fails with a FK error. Cheap,
      // synchronous, and idempotent; the daily maintenance sweep repeats it.
      startupTrace('reap-orphaned-store-children', logger);
      try {
        const { getRepositories } = await import('./lib/repositories/factory');
        await getRepositories().docMountFileLinks.sweepOrphanedStoreChildren();
      } catch (reapError) {
        logger.warn('Error reaping orphaned doc-store children, continuing startup', {
          context: 'instrumentation.register',
          error: reapError instanceof Error ? reapError.message : String(reapError),
        });
      }

      // ================================================================
      // PHASE 3.4a: Project Store Backfill
      // ================================================================
      // For every project, ensure its official document store is populated
      // with the four overlay files (description.md / instructions.md /
      // state.json / properties.json). The project-store read overlay reads
      // from these files with no DB-column fallback, so they must exist before
      // any overlay read. The cutover migration populates them authoritatively
      // (pre-Phase 3); this is the self-heal for imports and any project a
      // blocked migration left storeless while its columns still exist.
      // Synchronous so files exist before the first request hits.
      startupTrace('project-store-backfill', logger);
      try {
        const { backfillProjectStores } = await import('./lib/startup/backfill-project-stores');
        await backfillProjectStores();
      } catch (backfillError) {
        logger.warn('Error during project store backfill, continuing startup', {
          context: 'instrumentation.register',
          error: backfillError instanceof Error ? backfillError.message : String(backfillError),
        });
      }

      // Built-in roleplay templates now have fixed ids (#190). The migration
      // re-pointed the main database; a project's pointer lives in its store,
      // so it is re-pointed here, through the repository, once the stores exist.
      // A no-op once the migration's re-key map has been applied and cleared.
      startupTrace('rekey-project-roleplay-templates', logger);
      try {
        const { rekeyProjectRoleplayTemplatePointers } = await import('./lib/startup/rekey-project-roleplay-template-pointers');
        await rekeyProjectRoleplayTemplatePointers();
      } catch (rekeyError) {
        logger.warn('Error re-pointing projects at built-in roleplay templates, continuing startup', {
          context: 'instrumentation.register',
          error: rekeyError instanceof Error ? rekeyError.message : String(rekeyError),
        });
      }

      // ================================================================
      // PHASE 3.4: Ensure Project Scenario Infrastructure
      // ================================================================
      // For every project, make sure `officialMountPointId` is populated
      // (creating a `Project Files: <name>` store if needed) and the
      // `Scenarios/` folder exists inside it. Idempotent — steady-state
      // boots are a no-op for healed projects. Synchronous so newly
      // created stores are visible before the first request hits.
      startupTrace('project-scenarios', logger);
      try {
        const { ensureProjectScenariosForAllProjects } = await import(
          './lib/startup/ensure-project-scenarios'
        );
        await ensureProjectScenariosForAllProjects();
      } catch (ensureError) {
        logger.warn('Error ensuring project scenario infrastructure, continuing startup', {
          context: 'instrumentation.register',
          error: ensureError instanceof Error ? ensureError.message : String(ensureError),
        });
      }

      // ================================================================
      // PHASE 3.4b: Group store backfill + scenario/knowledge infrastructure
      // ================================================================
      // Groups mirror projects: each group's official store holds
      // description.md / properties.json / state.json plus Scenarios/ and
      // Knowledge/ folders. Backfill populates store files for any group whose
      // store is missing them (imports / a blocked migration), then ensure the
      // official store pointer and the two folders exist. Both idempotent and
      // synchronous so stores are visible before the first request hits.
      startupTrace('group-store-backfill', logger);
      try {
        const { backfillGroupStores } = await import('./lib/startup/backfill-group-stores');
        await backfillGroupStores();
      } catch (backfillError) {
        logger.warn('Error during group store backfill, continuing startup', {
          context: 'instrumentation.register',
          error: backfillError instanceof Error ? backfillError.message : String(backfillError),
        });
      }
      startupTrace('group-scenarios', logger);
      try {
        const { ensureGroupScenariosForAllGroups } = await import(
          './lib/startup/ensure-group-scenarios'
        );
        await ensureGroupScenariosForAllGroups();
      } catch (ensureError) {
        logger.warn('Error ensuring group scenario infrastructure, continuing startup', {
          context: 'instrumentation.register',
          error: ensureError instanceof Error ? ensureError.message : String(ensureError),
        });
      }

      // Companion: ensure the instance-wide "Quilltap General" mount has its
      // Scenarios/ folder. Idempotent and silent when the provisioning
      // migration hasn't run yet (returns null mountPointId).
      startupTrace('general-scenarios-folder', logger);
      try {
        const { resolveScenarioLocation } = await import('./lib/scenarios/location');
        const { getRepositories } = await import('./lib/repositories/factory');
        await resolveScenarioLocation('general', null, getRepositories(), { ensure: true });
      } catch (ensureError) {
        logger.warn('Error ensuring general scenarios folder, continuing startup', {
          context: 'instrumentation.register',
          error: ensureError instanceof Error ? ensureError.message : String(ensureError),
        });
      }

      // Companion: ensure the instance-wide "Quilltap General" mount has its
      // root state.json (the bottom tier of the state cascade). Idempotent and
      // silent when the mount hasn't been provisioned yet; never heals existing
      // content.
      startupTrace('general-state-file', logger);
      try {
        const { ensureGeneralStateFile } = await import(
          './lib/mount-index/general-state'
        );
        const seeded = await ensureGeneralStateFile();
        if (seeded) {
          logger.info('Seeded general state.json in the Quilltap General mount', {
            context: 'instrumentation.register',
          });
        }
      } catch (ensureError) {
        logger.warn('Error ensuring general state.json, continuing startup', {
          context: 'instrumentation.register',
          error: ensureError instanceof Error ? ensureError.message : String(ensureError),
        });
      }

      // ================================================================
      // PHASE 3.4c: Settle legacy file references (refactor 4.17 Phase 4)
      // ================================================================
      // The migration `retarget-file-references-to-links-v1` re-addressed the
      // main database's references to link ids. What it could not reach is
      // done here, through the write doors: disk-keyed `files` rows are filed
      // into a store, and project backgrounds and item pictures are rewritten.
      // After the vault backfills (items live in vaults) and the database-store
      // scan; held inside the UI gate below, so no one is editing while it
      // runs. A no-op once it has recorded `fileReferenceRetarget: "done"`.
      startupTrace('settle-legacy-file-references', logger);
      const fileReferencesSettled: Promise<unknown> = Promise.allSettled([vaultBackfillSettled, mountScanSettled])
        .then(async () => {
          const { settleLegacyFileReferences } = await import('./lib/startup/settle-legacy-file-references');
          await settleLegacyFileReferences();
        })
        .catch(async (settleError) => {
          const { getErrorMessage } = await import('./lib/error-utils');
          logger.warn('Error settling legacy file references; it runs again next boot', {
            context: 'instrumentation.register',
            error: getErrorMessage(settleError),
          });
        });

      // ================================================================
      // PHASE 3.5: Start Background Schedulers (non-critical)
      // ================================================================
      startupTrace('schedulers-and-watchers', logger);
      try {
        const { scheduleCleanup } = await import('./lib/background-jobs/scheduled-cleanup');
        scheduleCleanup();

        // Memory maintenance: one MEMORY_MAINTENANCE job per character, daily.
        const { scheduleMemoryMaintenance } = await import('./lib/memory/maintenance/scheduler');
        scheduleMemoryMaintenance();

        const { scheduleMaintenance } = await import('./lib/background-jobs/scheduled-maintenance');
        scheduleMaintenance();

        // Always starts; each run sweeps only while the Concierge's summary
        // classifier is on (Settings → The Concierge).
        const { scheduleDangerScan } = await import('./lib/background-jobs/scheduled-danger-scan');
        await scheduleDangerScan();

        // Reconcile autonomous-room rows that were mid-run when the server
        // last shut down. Must happen BEFORE scheduleAutonomousRooms() ticks,
        // so we don't race a fresh schedule against a stuck-running row.
        try {
          const { reconcileAutonomousRunsAtStartup } = await import('./lib/services/chat-message/autonomous-room.service');
          await reconcileAutonomousRunsAtStartup();
        } catch (reconcileError) {
          logger.warn('Failed to reconcile autonomous-room runs at startup, continuing', {
            context: 'instrumentation.register',
            error: reconcileError instanceof Error ? reconcileError.message : String(reconcileError),
          });
        }

        // Chats whose opening a restart broke off go back to 'pending', so the
        // next visit (or run start) resumes them from the phase they reached.
        try {
          const { reconcileStaleOpeningsAtStartup } = await import('./lib/chat/opening/run');
          const { getRepositories } = await import('./lib/repositories/factory');
          await reconcileStaleOpeningsAtStartup(getRepositories());
        } catch (openingError) {
          logger.warn('Failed to reconcile broken-off chat openings at startup, continuing', {
            context: 'instrumentation.register',
            error: openingError instanceof Error ? openingError.message : String(openingError),
          });
        }

        const { scheduleAutonomousRooms } = await import('./lib/background-jobs/scheduled-autonomous-rooms');
        scheduleAutonomousRooms();

        // Resume jobs left pending by the last run. This used to wait for the
        // first poll of `GET /api/v1/system/jobs`, which started the processor
        // as a side effect; a read no longer writes, so boot starts it.
        const { ensureProcessorRunning } = await import('./lib/background-jobs/processor');
        ensureProcessorRunning();
        logger.debug('Background-job processor started at boot', { context: 'instrumentation.register' });

        // Start filesystem watcher for real-time sync
        const { startWatcher } = await import('./lib/file-storage/watcher');
        startWatcher();

        // Start mount point watchers for real-time Scriptorium re-indexing
        const { startMountWatchers } = await import('./lib/mount-index/watcher');
        startMountWatchers().catch((watcherError) => {
          logger.warn('Mount point watchers failed to start', {
            context: 'instrumentation.register',
            error: watcherError instanceof Error ? watcherError.message : String(watcherError),
          });
        });

        // Stop both watchers in the shutdown drain, ahead of the database close.
        const { registerWatcherShutdownDrain } = await import('./lib/startup/watcher-shutdown');
        registerWatcherShutdownDrain();

        logger.info('Background schedulers and filesystem watchers started', {
          context: 'instrumentation.register',
        });
      } catch (schedulerError) {
        logger.warn('Error starting background schedulers, continuing startup', {
          context: 'instrumentation.register',
          error: schedulerError instanceof Error ? schedulerError.message : String(schedulerError),
        });
      }

      // ================================================================
      // PHASE 3.6: Reconcile half-rendered / un-embedded conversations
      // ================================================================
      // Self-heal for the Scriptorium pipeline: re-enqueue a CONVERSATION_RENDER
      // for any chat with real messages but no rendered Markdown, or with
      // interchange chunks that were never embedded (e.g. the embedder was down
      // when the turn fired). Fire-and-forget so a backlog can't delay
      // readiness; a no-op on a healthy instance. Runs every boot because the
      // gap recurs. Enqueued here, after the job processor is available.
      startupTrace('reconcile-conversation-rendering', logger);
      try {
        const { reconcileConversationRendering } = await import(
          './lib/startup/reconcile-conversation-rendering'
        );
        reconcileConversationRendering().catch((reconcileError) => {
          logger.warn('Conversation render reconciliation failed', {
            context: 'instrumentation.register',
            error: reconcileError instanceof Error ? reconcileError.message : String(reconcileError),
          });
        });
      } catch (reconcileImportError) {
        logger.warn('Failed to import conversation render reconciliation module', {
          context: 'instrumentation.register',
          error: reconcileImportError instanceof Error ? reconcileImportError.message : String(reconcileImportError),
        });
      }

      // ================================================================
      // PHASE 3.65: Reconcile the chat-message full-text search index
      // ================================================================
      // The index is trigger-maintained, but a table rebuild of
      // `chat_messages` would drop those triggers silently and leave search
      // quietly stale. Replay the IF NOT EXISTS DDL and compare eligible rows
      // against indexed rows; rebuild only on a mismatch. Two indexed counts
      // on a healthy instance. Awaited rather than fire-and-forget: it is a
      // no-op in the common case, and a stale index is what the search bar
      // reads the moment the UI is up.
      startupTrace('reconcile-chat-message-fts', logger);
      try {
        const { reconcileChatMessageFts } = await import(
          './lib/startup/reconcile-chat-message-fts'
        );
        await reconcileChatMessageFts();
      } catch (ftsReconcileError) {
        logger.warn('Chat message FTS reconciliation failed', {
          context: 'instrumentation.register',
          error: ftsReconcileError instanceof Error ? ftsReconcileError.message : String(ftsReconcileError),
        });
      }

      // ================================================================
      // PHASE 3.66: Reconcile the help index against the help files on disk
      // ================================================================
      // Every help file is re-read and compared by content hash: new and
      // edited pages are rewritten and re-sliced, deleted ones pruned, and a
      // HELP_DOC embedding job is queued for any page missing its own vector
      // or a section's. Only help docs are touched — never memories or store
      // chunks. Awaited: it is file reads plus two small queries when nothing
      // changed, and it must finish its writes before Phase 3.7 can enqueue a
      // reindex whose job-child sync would otherwise race it.
      startupTrace('reconcile-help-docs', logger);
      try {
        const { ensureHelpDocsSynced } = await import('./lib/help/help-doc-sync');
        await ensureHelpDocsSynced();
      } catch (helpReconcileError) {
        logger.warn('Help doc reconciliation failed', {
          context: 'instrumentation.register',
          error: helpReconcileError instanceof Error ? helpReconcileError.message : String(helpReconcileError),
        });
      }

      // ================================================================
      // PHASE 3.7: Reconcile embedding dimensions against the default profile
      // ================================================================
      // There is one embedding standard per instance — the default profile's
      // output. This pass deletes non-conforming vector-index entries, snaps
      // index metadata, and enqueues a mismatched-dim reindex for anything
      // that needs re-embedding (stale chats included — conversation-chunk
      // embeddings are never cold-tiered).
      // Fire-and-forget: a large backlog must not delay readiness; a no-op
      // (COUNT-only) on a conforming corpus. Runs every boot because the gap
      // recurs (killed reindexes, restored backups, provider outages).
      startupTrace('reconcile-embedding-dimensions', logger);
      try {
        const { reconcileEmbeddingDimensions } = await import(
          './lib/startup/reconcile-embedding-dimensions'
        );
        reconcileEmbeddingDimensions().catch((dimReconcileError) => {
          logger.warn('Embedding dimension reconciliation failed', {
            context: 'instrumentation.register',
            error: dimReconcileError instanceof Error ? dimReconcileError.message : String(dimReconcileError),
          });
        });
      } catch (dimReconcileImportError) {
        logger.warn('Failed to import embedding dimension reconciliation module', {
          context: 'instrumentation.register',
          error: dimReconcileImportError instanceof Error ? dimReconcileImportError.message : String(dimReconcileImportError),
        });
      }

      // ================================================================
      // PHASE 3.8: Refit a Built-in (TF-IDF) vocabulary that is due
      // ================================================================
      // The dimension pass above skips BUILTIN defaults; their width is the
      // fitted vocabulary's. Refit when there is no vocabulary, when it was
      // fitted before the BUILTIN path stopped embedding anchor lines, or when
      // the corpus has drifted (builtin-tfidf-memory-tuning §6). Fire-and-
      // forget; a no-op on neural defaults and current vocabularies.
      startupTrace('builtin-refit-check', logger);
      try {
        const { checkBuiltinRefit } = await import('./lib/embedding/builtin-refit-policy');
        void checkBuiltinRefit();
      } catch (builtinRefitImportError) {
        logger.warn('Failed to import the TF-IDF refit check', {
          context: 'instrumentation.register',
          error: builtinRefitImportError instanceof Error ? builtinRefitImportError.message : String(builtinRefitImportError),
        });
      }

      // ================================================================
      // PHASE 4: Mark startup complete
      // ================================================================
      startupTrace('mark-ready', logger);
      startupState.setPhase('complete');
      startupState.markReady();
      startupProgress.setCurrent('subsystem:ready');

      logger.info('All services initialized successfully', {
        context: 'instrumentation.register',
        migrationsComplete: startupState.areMigrationsComplete(),
      });

      // ================================================================
      // PHASE 4.5: Track background settling (UI gate only)
      // ================================================================
      // The server is `isReady` and serving now, but the Phase 3.2 vault
      // backfill chain, the Phase 3.3 database-store scan and the Phase 3.4c
      // file-reference settle may still be running.
      // Until they settle, server-rendered pages (the home dashboard especially) can read
      // empty/partial data and look like total data loss. Flip a UI-only
      // `backgroundSettled` flag once both finish so the startup gate can hold
      // the progress screen until then and refresh server-rendered content on
      // release. Bounded by a cap so a hung job can't wedge the gate forever;
      // this never gates request handling (that's `isReady`).
      startupTrace('track-background-settling', logger);
      const SETTLE_CAP_MS = 5 * 60_000;
      void Promise.race([
        Promise.allSettled([vaultBackfillSettled, mountScanSettled, fileReferencesSettled]),
        new Promise((resolve) => setTimeout(resolve, SETTLE_CAP_MS)),
      ]).then(() => {
        if (!startupState.isBackgroundSettled()) {
          startupState.markBackgroundSettled();
        }
      });
    } catch (error) {
      logger.error('Fatal error initializing services', {
        context: 'instrumentation.register',
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      // Mark startup as failed but allow server to start. The message is what
      // the startup screen shows under its headline.
      startupState.setError(error instanceof Error ? error.message : String(error));
      startupState.setPhase('failed');
      startupProgress.publish({
        rawLabel: 'subsystem:errored',
        level: 'error',
        detail: error instanceof Error ? error.message : String(error),
      });
      // Don't throw - allow server to start even if initialization fails
    }
  }
}
