/**
 * What a repair of rows is, so that a migration can say whether a file from an
 * older version needs it too (refactor 5.1, S14.P15).
 *
 * A migration puts right the rows an instance has. A backup, or a `.qtap` file,
 * brings in rows as an older version left them, and neither a restore nor an
 * import runs migrations. A migration that changes rows a backup carries
 * therefore declares `carriedRows` (`migrations/types.ts`): the repair here, or
 * why a file needs none. `lib/backup/row-repairs.ts` runs what a file lacks.
 *
 * A repair logs nothing, because a migration must not load the app's logger: it
 * reports, and its caller logs. It is safe to run twice. It leaves every row's
 * `updatedAt` as the file has it.
 *
 * @module migrations/lib/row-repairs/types
 */

import type { Database as DatabaseType } from 'better-sqlite3';

/** A row as a file holds it. Nothing has checked it yet, so any field may be missing or of another type. */
export type FileRow = Record<string, unknown>;

/**
 * The kinds of rows a repair reads or changes, as a backup and a `.qtap` file
 * both name them. A kind the file does not carry is absent. A repair puts a
 * changed copy of a row in its place in the array, and never changes the row
 * itself: the arrays are the repairs' own, the rows still the caller's.
 */
export interface FileRows {
  connectionProfiles?: FileRow[];
  /** With their `participants` and `messages`. */
  chats?: FileRow[];
  memories?: FileRow[];
  conversationAnnotations?: FileRow[];
  /** The time zone the memory calendar will have here once the rows are in. Asked only when a row needs it; throws when it cannot be read. */
  timeZone: () => Promise<string>;
  /**
   * When the messages with these ids were said, for those this instance holds.
   * A file of characters, or an archived character's bundle, carries memories
   * without their chats, which can still be here. Throws when it cannot be read.
   */
  messageDates: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}

/** The databases a repair of written rows works on. One that is not open is null, and its rows were not written either. */
export interface RepairDatabases {
  main: DatabaseType | null;
  mountIndex: DatabaseType | null;
}

/** Which store rows the restore wrote; null when what was here before could not be listed. */
export interface WrittenRows {
  link: (id: string) => boolean;
  folder: (id: string) => boolean;
}

/** One row worth naming in the log: what was done with it, or why it was left. */
export interface RepairDetail {
  message: string;
  context: Record<string, unknown>;
}

export interface RepairReport {
  changed: number;
  /** Rows that could not be read or changed, and stay as the file has them. */
  skipped: number;
  /** Sentences for the person, for the warnings of the restore or import. */
  notes?: string[];
  /** Logged at `warn`, one line each. */
  details?: RepairDetail[];
}

export interface RowRepair {
  /** The id of the migration that made this repair on an instance's own rows. */
  id: string;
  /** The first release whose start-up made it. */
  since: string;
  /**
   * A release whose development builds may lack the repair although their
   * number is higher than `since`: the line that was open on `main` when the
   * repair was written. Asked only of a file with no list of repairs.
   */
  notInDevBuildsOf?: string;
  /**
   * Why every file gets the repair, whatever version made it and whatever it
   * lists: the fault can still arise, and mending a sound row changes nothing.
   */
  always?: string;
  /** What it does, to follow "Failed to" in a warning. */
  what: string;
  /** On rows as the file holds them, before anything is written. Runs for `.qtap` too. */
  onFile?: (rows: FileRows) => RepairReport | Promise<RepairReport>;
  /**
   * On the rows a restore wrote. `links-in` is straight after the file links
   * are written; `all-in` is after the last step that writes a store file.
   */
  onDatabase?: {
    at: 'links-in' | 'all-in';
    run: (db: RepairDatabases, written: WrittenRows | null) => RepairReport | Promise<RepairReport>;
  };
}

/** Nothing to do. */
export const NOTHING_REPAIRED: RepairReport = { changed: 0, skipped: 0 };

/** Put a changed copy of a row in its place. The row itself stays as the caller has it. */
export function replaceRow(rows: FileRow[], index: number, change: FileRow): void {
  rows[index] = { ...rows[index], ...change };
}
