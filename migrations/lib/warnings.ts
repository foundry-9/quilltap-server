/**
 * The migration-warnings channel, from the migrations' side.
 *
 * A warning pushed here is shown to the user once the app is up (the toast
 * raised by `MigrationWarningNotifier`, read from
 * `/api/v1/system/migration-warnings`). The migrations cannot import the
 * start-up state, so they leave warnings on `globalThis`, and the start-up
 * state (`lib/startup/startup-state.ts`) takes them in the next time it is
 * read.
 *
 * @module migrations/lib/warnings
 */

declare global {
  var __quilltapMigrationWarnings: string[] | undefined;
}

/** Queue a warning for the user. Never throws. */
export function addMigrationWarning(message: string): void {
  if (!global.__quilltapMigrationWarnings) {
    global.__quilltapMigrationWarnings = [];
  }
  global.__quilltapMigrationWarnings.push(message);
}
