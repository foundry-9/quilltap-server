/**
 * What stopped start-up, as a screen shows it: the version guard's block, the
 * instance lock's conflict, and a file of the instance that cannot be used, the
 * three things `/api/health` reports with a 409.
 *
 * Types only, and no import: the browser's health check
 * (`lib/ui/startup/health-check.ts`, used by the app of the 5.0 port) names
 * these, and a type import of `startup-state.ts` itself would put the server
 * behind it into the browser's type-check. `startup-state.ts` re-exports every
 * one.
 *
 * @module lib/startup/startup-stops.types
 */

/** Version guard block details for UI display */
export interface VersionGuardBlock {
  currentVersion: string;
  highestVersion: string;
}

/**
 * Why the instance lock stopped start-up — the InstanceLockError's `kind`
 * (`InstanceLockErrorKind`, `lib/database/backends/sqlite/instance-lock.ts`):
 * `held` names a live holder; `unreadable` and `incomplete` have none. Written
 * out here so this module imports nothing; `reportInstanceLockConflict`
 * assigns the error's kind to it, so the two cannot drift apart unnoticed.
 */
export type InstanceLockConflictKind = 'held' | 'unreadable' | 'incomplete';

/** Instance lock conflict details for UI display */
export interface InstanceLockConflict {
  kind: InstanceLockConflictKind;
  /** The server's own account of why it stopped (the InstanceLockError message). */
  message: string;
  /** The holder's details. Placeholders unless `kind` is `held`. */
  pid: number;
  hostname: string;
  environment: string;
  startedAt: string;
  lockPath: string;
}

/**
 * A file the instance cannot start without, and what is wrong with it. One
 * shape for every such file: another one (the key file, S15.P12) is a new
 * `file`, with its own words on the page (`web/src/app/startup/file-problem-gate.ts`).
 */
export interface StartupFileProblem {
  file: 'mount-index';
  /** `empty`: a file is there, without what the main database says it holds. */
  cause: 'missing' | 'empty';
  fileName: string;
  /** The folder the file belongs in. */
  folder: string;
}
