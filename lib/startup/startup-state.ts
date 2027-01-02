/**
 * Startup State Tracking
 *
 * Tracks the state of server startup, including whether migrations have completed.
 * This is used to ensure data access waits for migrations before serving requests.
 *
 * The startup sequence is:
 * 1. 'pending' - Server just started
 * 2. 'migrations' - Running startup migrations (CRITICAL - must complete)
 * 3. 'plugin-updates' - Scheduling the update check for npm-installed plugins
 *    (it runs after plugin init, in the background, and installs nothing)
 * 4. 'plugins' - Plugin initialization in progress
 * 5. 'file-storage' - File storage initialization in progress
 * 6. 'seeding' - Seeding initial data (first startup only, non-blocking;
 *    after file storage and the structural-table check, so the sample
 *    characters' vaults have their tables)
 * 7. 'complete' - All initialization complete
 * 8. 'failed' - Initialization failed (server still runs but may have issues)
 *
 * NOTE: State is stored in `global` so every copy of this module in the
 * process shares it: start-up runs in the copy `server/main.ts` holds, and the
 * development server re-runs a changed module for the API routes.
 */

import { logger } from '@/lib/logger';
import type { PluginUpdateCheck } from '@/lib/plugins/version-checker';
import type { DbKeyState } from './dbkey';

/**
 * @deprecated Use DbKeyState from './dbkey' instead
 */
export type PepperState = DbKeyState;

export type StartupPhase =
  | 'pending'
  | 'locked'
  | 'migrations'
  | 'seeding'
  | 'plugin-updates'
  | 'plugins'
  | 'file-storage'
  | 'complete'
  | 'failed';

// What stopped start-up, as a screen shows it (the version guard's block, the
// instance lock's conflict, a file that cannot be used), lives in
// `startup-stops.types.ts`, a module with no server import, so the browser's
// health check can name the shapes.
import type { InstanceLockConflict, InstanceLockConflictKind, StartupFileProblem, VersionGuardBlock } from './startup-stops.types';
export type { InstanceLockConflict, InstanceLockConflictKind, StartupFileProblem, VersionGuardBlock };

/** Why start-up stopped for good: the names `/api/health` reports. */
export type StartupStopReason = 'lock-conflict' | 'version-blocked' | 'file-unavailable' | 'failed';

/**
 * A start-up that stopped and will not finish in this process: an instance
 * lock conflict, a version guard block, a file that cannot be used, or the
 * `failed` phase. The details are
 * the ones the start-up screen already reads from the start-up status route.
 */
export interface StartupStop {
  reason: StartupStopReason;
  /** The server's account of why (the start-up error message), if it has one. */
  errorMessage: string | null;
  instanceLockConflict?: InstanceLockConflict;
  versionGuardBlock?: VersionGuardBlock;
  fileProblem?: StartupFileProblem;
}

interface StartupStateData {
  phase: StartupPhase;
  migrationsComplete: boolean;
  /**
   * True from the start of this process's start-up (`runServerStartup()`
   * from `server/main.ts`, run again after an unlock) until its database
   * migrations and the embedding repair have run. A start-up that stops
   * before then (the version guard, an instance lock conflict, an error
   * thrown before the migrations finish) leaves it set. A process that never runs start-up (the job
   * child, the CLI's core, tests) never sets it. While it is set no plugin
   * module is loaded: the saved on/off choices are read only from a migrated
   * database.
   */
  startupMigrationsPending?: boolean;
  isReady: boolean;
  /**
   * True once the fire-and-forget post-startup backfills (character vault
   * backfill chain + the database-backed store scan) have settled. These
   * finish well after the server is `isReady` and serving, so server-rendered
   * pages — the home dashboard especially — can read empty/partial data mid-settle and look
   * like total data loss. This is a UI-only signal: the startup gate holds the
   * progress screen until it flips, then refreshes server-rendered content. It
   * deliberately does NOT gate request handling (that's `isReady`'s job), so a
   * long mount scan never 503s the API.
   */
  backgroundSettled: boolean;
  startTime: number;
  readyTime: number | null;
  error: string | null;
  /** What the startup plugin update check found (null until it finishes) */
  pluginUpdateCheck: PluginUpdateCheck | null;
  /** True while the startup plugin update check is running */
  pluginUpdateCheckPending: boolean;
  /** Whether the update notice has been shown to the client */
  upgradesNotified: boolean;
  /** Database key state */
  pepperState: DbKeyState;
  /** Whether the server is in locked mode (waiting for passphrase) */
  isLockedMode: boolean;
  /** Migration warnings to surface to the user */
  migrationWarnings: string[];
  /** Whether migration warning notifications have been sent to the client */
  migrationWarningsNotified: boolean;
  /** Instance lock conflict info when another process holds the database */
  instanceLockConflict: InstanceLockConflict | null;
  /** Version guard block info when running an older version against a newer database */
  versionGuardBlock: VersionGuardBlock | null;
  /** A file the instance cannot start without, when it is missing or empty */
  fileProblem: StartupFileProblem | null;
  /**
   * Damaged tables found by the boot-time structural check
   * (`verify-structural-tables.ts`, bug 176). Reported by `/api/health`.
   */
  structuralProblems: string[];
}

// Extend globalThis type for our startup state
declare global {
  var __quilltapStartupState: StartupStateData | undefined;
  var __quilltapStartupReadyPromise: Promise<void> | undefined;
  var __quilltapStartupReadyResolve: (() => void) | undefined;
  var __quilltapMigrationWarnings: string[] | undefined;
}

/**
 * Get or create the global startup state
 * Using global ensures state persists across module reloads
 */
function getGlobalState(): StartupStateData {
  if (!global.__quilltapStartupState) {
    // In test environment, default pepper to resolved so tests don't need
    // to explicitly configure the pepper vault
    const isTest = process.env.NODE_ENV === 'test';
    global.__quilltapStartupState = {
      phase: 'pending',
      migrationsComplete: false,
      startupMigrationsPending: false,
      isReady: false,
      backgroundSettled: false,
      startTime: Date.now(),
      readyTime: null,
      error: null,
      pluginUpdateCheck: null,
      pluginUpdateCheckPending: false,
      upgradesNotified: false,
      pepperState: isTest ? 'resolved' : 'needs-setup',
      isLockedMode: false,
      migrationWarnings: [],
      migrationWarningsNotified: false,
      instanceLockConflict: null,
      versionGuardBlock: null,
      fileProblem: null,
      structuralProblems: [],
    };
  }

  // Absorb any migration warnings pushed to the global before startup state was created
  if (global.__quilltapMigrationWarnings && global.__quilltapMigrationWarnings.length > 0) {
    global.__quilltapStartupState.migrationWarnings.push(...global.__quilltapMigrationWarnings);
    global.__quilltapMigrationWarnings = [];
  }

  return global.__quilltapStartupState;
}

/**
 * Get the ready promise resolver
 */
function getReadyResolve(): (() => void) | undefined {
  return global.__quilltapStartupReadyResolve;
}

/**
 * Set the ready promise resolver
 */
function setReadyResolve(resolve: (() => void) | undefined): void {
  global.__quilltapStartupReadyResolve = resolve;
}

/**
 * Get the ready promise
 */
function getReadyPromise(): Promise<void> | undefined {
  return global.__quilltapStartupReadyPromise;
}

/**
 * Set the ready promise
 */
function setReadyPromise(promise: Promise<void> | undefined): void {
  global.__quilltapStartupReadyPromise = promise;
}

/** Names the file, its folder and the way out: the desktop shell shows this text alone. */
function fileProblemText({ fileName, folder, cause }: StartupFileProblem): string {
  return cause === 'missing'
    ? `The database file ${fileName} is missing from ${folder}. Stop Quilltap, put the file back there or restore a backup of it, and start Quilltap again.`
    : `The database file ${fileName} in ${folder} holds none of your characters. Stop Quilltap, move that file aside, put the original there or restore a backup of it, and start Quilltap again.`;
}

/**
 * Startup state management singleton
 */
export const startupState = {
  /**
   * Get the current startup phase
   */
  getPhase(): StartupPhase {
    return getGlobalState().phase;
  },

  /**
   * Set the current startup phase
   */
  setPhase(phase: StartupPhase): void {
    const state = getGlobalState();
    const previousPhase = state.phase;
    state.phase = phase;
    if (phase === 'failed') {
      // If startup failed, resolve the ready promise anyway
      // so waiting code doesn't hang forever
      const readyResolve = getReadyResolve();
      if (readyResolve) {
        readyResolve();
      }
    }
  },

  /**
   * Mark migrations as complete
   */
  markMigrationsComplete(): void {
    const state = getGlobalState();
    state.migrationsComplete = true;
  },

  /**
   * Check if migrations are complete
   */
  areMigrationsComplete(): boolean {
    return getGlobalState().migrationsComplete;
  },

  /**
   * Mark that this process's start-up has begun and its database migrations
   * have not run yet. Called at the top of start-up, every time it runs.
   */
  markStartupMigrationsPending(): void {
    getGlobalState().startupMigrationsPending = true;
    logger.debug('Start-up migrations pending: plugin modules wait for them', { context: 'startup-state' });
  },

  /**
   * Mark that this process's start-up has run its database migrations (and
   * the embedding repair after them).
   */
  markStartupMigrationsSettled(): void {
    getGlobalState().startupMigrationsPending = false;
    logger.debug('Start-up migrations settled: plugin modules may load', { context: 'startup-state' });
  },

  /**
   * Whether this process's start-up has begun and not yet run its database
   * migrations. False in a process that never runs start-up.
   */
  areStartupMigrationsPending(): boolean {
    return getGlobalState().startupMigrationsPending === true;
  },

  /**
   * Mark the server as ready
   */
  markReady(): void {
    const state = getGlobalState();
    state.isReady = true;
    state.readyTime = Date.now();

    logger.info('Server startup complete', {
      context: 'startup-state.markReady',
      totalStartupMs: state.readyTime - state.startTime,
      migrationsComplete: state.migrationsComplete,
    });

    // Resolve the ready promise
    const readyResolve = getReadyResolve();
    if (readyResolve) {
      readyResolve();
    }
  },

  /**
   * Check if the server is ready
   */
  isReady(): boolean {
    return getGlobalState().isReady;
  },

  /**
   * Mark the post-startup background backfills (character vault backfill +
   * database-backed store scan) as settled. Idempotent. UI-only — see the field doc on
   * `backgroundSettled`; this never affects request gating.
   */
  markBackgroundSettled(): void {
    const state = getGlobalState();
    if (state.backgroundSettled) {
      return;
    }
    state.backgroundSettled = true;
    logger.info('Background settling complete — startup gate may release', {
      context: 'startup-state.markBackgroundSettled',
    });
  },

  /**
   * Whether the post-startup background backfills have settled.
   */
  isBackgroundSettled(): boolean {
    return getGlobalState().backgroundSettled;
  },

  /**
   * Set an error message
   */
  setError(error: string): void {
    getGlobalState().error = error;
  },

  /**
   * Get startup stats
   */
  getStats(): StartupStateData {
    return { ...getGlobalState() };
  },

  /**
   * Note that the startup plugin update check ended without a result (it
   * failed, or there was no npm-installed plugin to check)
   */
  clearPluginUpdateCheckPending(): void {
    getGlobalState().pluginUpdateCheckPending = false;
  },

  /**
   * Note that the startup plugin update check has begun (it runs in the
   * background, so the notice knows to look again)
   */
  markPluginUpdateCheckStarted(): void {
    getGlobalState().pluginUpdateCheckPending = true;
  },

  /**
   * Whether the startup plugin update check is still running
   */
  isPluginUpdateCheckPending(): boolean {
    return getGlobalState().pluginUpdateCheckPending;
  },

  /**
   * Store what the startup plugin update check found
   */
  setPluginUpdateCheck(check: PluginUpdateCheck): void {
    const state = getGlobalState();
    state.pluginUpdateCheck = check;
    state.pluginUpdateCheckPending = false;
    logger.debug('Plugin update check recorded', {
      context: 'startup-state.setPluginUpdateCheck',
      checkedAt: check.checkedAt,
      available: check.available.length,
      needsNewerQuilltap: check.needsNewerQuilltap.length,
    });
  },

  /**
   * Get what the startup plugin update check found (null until it finishes)
   */
  getPluginUpdateCheck(): PluginUpdateCheck | null {
    return getGlobalState().pluginUpdateCheck;
  },

  /**
   * Mark that the update notice has been shown to the client
   */
  markUpgradesNotified(): void {
    const state = getGlobalState();
    state.upgradesNotified = true;
  },

  /**
   * Whether the startup check found updates this Quilltap can install that
   * the client has not been told about yet
   */
  hasUnnotifiedPluginUpdates(): boolean {
    const state = getGlobalState();
    if (state.upgradesNotified) {
      return false;
    }
    return (state.pluginUpdateCheck?.available.length ?? 0) > 0;
  },

  /**
   * Set the database key state
   */
  setPepperState(state: DbKeyState): void {
    const globalState = getGlobalState();
    globalState.pepperState = state;
    // Enter locked mode if passphrase is needed
    if (state === 'needs-passphrase') {
      globalState.isLockedMode = true;
    } else if (state === 'resolved') {
      globalState.isLockedMode = false;
    }
  },

  /**
   * Get the database key state
   */
  getPepperState(): DbKeyState {
    return getGlobalState().pepperState;
  },

  /**
   * Check if the pepper is available and encryption is ready.
   * Both 'resolved' and 'needs-vault-storage' are operational states
   * — the pepper IS in process.env and works, just needs vault storage.
   */
  isPepperResolved(): boolean {
    const state = getGlobalState().pepperState;
    return state === 'resolved' || state === 'needs-vault-storage';
  },

  /**
   * Check if the server is in locked mode (waiting for passphrase).
   *
   * In locked mode, most API routes return 423 Locked and the server
   * only responds to health checks, unlock endpoints, and setup pages.
   */
  isLockedMode(): boolean {
    return getGlobalState().isLockedMode;
  },

  /**
   * Add a migration warning to surface to the user
   */
  addMigrationWarning(message: string): void {
    const state = getGlobalState();
    state.migrationWarnings.push(message);
  },

  /**
   * Get all migration warnings
   */
  getMigrationWarnings(): string[] {
    return [...getGlobalState().migrationWarnings];
  },

  /**
   * Check if there are any migration warnings
   */
  hasMigrationWarnings(): boolean {
    return getGlobalState().migrationWarnings.length > 0;
  },

  /**
   * Check if there are un-notified migration warnings
   */
  hasUnnotifiedMigrationWarnings(): boolean {
    const state = getGlobalState();
    return !state.migrationWarningsNotified && state.migrationWarnings.length > 0;
  },

  /**
   * Mark migration warnings as notified
   */
  markMigrationWarningsNotified(): void {
    const state = getGlobalState();
    state.migrationWarningsNotified = true;
  },

  /**
   * Record the boot-time structural check's findings (empty when sound).
   */
  setStructuralProblems(problems: string[]): void {
    getGlobalState().structuralProblems = [...problems];
  },

  /**
   * Damaged tables found by the boot-time structural check.
   */
  getStructuralProblems(): string[] {
    return [...(getGlobalState().structuralProblems ?? [])];
  },

  /**
   * Set version guard block details.
   * Called when the running version is older than the database's highest version.
   */
  setVersionGuardBlock(block: VersionGuardBlock): void {
    const state = getGlobalState();
    state.versionGuardBlock = block;
    state.phase = 'failed';
    state.error = `Database was last used by Quilltap v${block.highestVersion}, but this is v${block.currentVersion}`;
  },

  /**
   * Get version guard block details, if any.
   */
  getVersionGuardBlock(): VersionGuardBlock | null {
    return getGlobalState().versionGuardBlock;
  },

  /**
   * Record a file the instance cannot start without, and stop start-up there.
   */
  setFileProblem(problem: StartupFileProblem): void {
    const state = getGlobalState();
    state.fileProblem = problem;
    state.phase = 'failed';
    state.error = fileProblemText(problem);
  },

  /**
   * Get the file that stopped start-up, if any.
   */
  getFileProblem(): StartupFileProblem | null {
    return getGlobalState().fileProblem;
  },

  /**
   * Set instance lock conflict details.
   * Called when InstanceLockError is caught during database initialization.
   */
  setInstanceLockConflict(conflict: InstanceLockConflict): void {
    const state = getGlobalState();
    state.instanceLockConflict = conflict;
    state.phase = 'failed';
    // Only a held lock has a holder to name; otherwise the PID is a placeholder.
    state.error = conflict.kind === 'held'
      ? `Database locked by another instance (PID ${conflict.pid}, ${conflict.environment})`
      : conflict.message;
  },

  /**
   * Get instance lock conflict details, if any.
   */
  getInstanceLockConflict(): InstanceLockConflict | null {
    return getGlobalState().instanceLockConflict;
  },

  /**
   * Whether start-up has stopped for good, and why: the server is not ready
   * and an instance lock conflict, a version guard block, a file that cannot
   * be used or the `failed` phase is recorded. Null while start-up is still running (or locked, or
   * waiting for setup) and once it is ready. The readiness gate refuses API
   * requests at once while this answers.
   */
  getStartupStop(): StartupStop | null {
    const state = getGlobalState();
    if (state.isReady) return null;
    if (state.instanceLockConflict) {
      return { reason: 'lock-conflict', errorMessage: state.error, instanceLockConflict: state.instanceLockConflict };
    }
    if (state.versionGuardBlock) {
      return { reason: 'version-blocked', errorMessage: state.error, versionGuardBlock: state.versionGuardBlock };
    }
    if (state.fileProblem) {
      return { reason: 'file-unavailable', errorMessage: state.error, fileProblem: state.fileProblem };
    }
    if (state.phase === 'failed') {
      return { reason: 'failed', errorMessage: state.error };
    }
    return null;
  },

  /**
   * Wait for the server to be ready
   * Returns immediately if already ready
   * Times out after maxWaitMs (default 30 seconds)
   */
  async waitForReady(maxWaitMs: number = 30000): Promise<boolean> {
    const state = getGlobalState();

    // Already ready
    if (state.isReady) {
      return true;
    }

    // Create the ready promise if it doesn't exist
    let readyPromise = getReadyPromise();
    if (!readyPromise) {
      readyPromise = new Promise<void>((resolve) => {
        setReadyResolve(resolve);
      });
      setReadyPromise(readyPromise);
    }

    // Wait with timeout
    const timeoutPromise = new Promise<void>((resolve) => {
      setTimeout(resolve, maxWaitMs);
    });

    await Promise.race([readyPromise, timeoutPromise]);

    return getGlobalState().isReady;
  },

  /**
   * Wait for migrations to complete
   * If startup hasn't completed migrations yet, this will wait
   * Returns true if migrations are complete, false if timed out
   *
   * Note: migrations run in start-up (`run-migrations`), before the server's
   * listener opens. This wait is now primarily a safety check for edge cases
   * (the start-up that runs again after an unlock, with the listener open).
   */
  async waitForMigrations(maxWaitMs: number = 30000): Promise<boolean> {
    const state = getGlobalState();

    // Already complete
    if (state.migrationsComplete) {
      return true;
    }

    // Wait for ready (which includes migrations)
    const startWait = Date.now();
    const pollInterval = 100;

    while (Date.now() - startWait < maxWaitMs) {
      const currentState = getGlobalState();
      if (currentState.migrationsComplete || currentState.phase === 'complete' || currentState.phase === 'failed') {
        return currentState.migrationsComplete;
      }
      await new Promise((resolve) => setTimeout(resolve, pollInterval));
    }

    const currentState = getGlobalState();
    logger.warn('Timed out waiting for migrations', {
      context: 'startup-state.waitForMigrations',
      maxWaitMs,
      currentPhase: currentState.phase,
      migrationsComplete: currentState.migrationsComplete,
    });

    return currentState.migrationsComplete;
  },

  /**
   * Reset state (for testing)
   */
  reset(): void {
    global.__quilltapStartupState = {
      phase: 'pending',
      migrationsComplete: false,
      startupMigrationsPending: false,
      isReady: false,
      backgroundSettled: false,
      startTime: Date.now(),
      readyTime: null,
      error: null,
      pluginUpdateCheck: null,
      pluginUpdateCheckPending: false,
      upgradesNotified: false,
      pepperState: 'needs-setup',
      isLockedMode: false,
      migrationWarnings: [],
      migrationWarningsNotified: false,
      instanceLockConflict: null,
      versionGuardBlock: null,
      fileProblem: null,
      structuralProblems: [],
    };
    global.__quilltapMigrationWarnings = [];
    setReadyPromise(undefined);
    setReadyResolve(undefined);
  },
};
