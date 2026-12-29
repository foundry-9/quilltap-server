/**
 * The operator's form for a built-in tool — the choices Run Tool offers for a
 * parameter in place of a blank text box (the objects a character owns, the
 * other characters at the table, the letters in a postbox, the files in a
 * store…).
 *
 * The server resolves them for one tool, as one character would run it in one
 * chat (`lib/tools/operator-form/resolve.ts`, served by
 * `GET /api/v1/chats/[id]?action=run-tool-choices`); the dialog only renders
 * what it is given. A field with no entry is an ordinary form field.
 *
 * Client-safe: types only.
 *
 * @module tools/operator-form/types
 */

/** One thing a field may be set to. */
export interface ToolFieldChoice {
  /** What is sent as the argument. */
  value: string | number;
  /** What the operator reads. */
  label: string;
  /** A second, quieter line: a state, a tier, a date. */
  detail?: string;
  /** A heading the choice is listed under. */
  group?: string;
  /** A small picture of the choice (an image to keep, attach or describe). */
  thumbnail?: string;
  /**
   * Other arguments this choice fills in when it is picked (a memory's
   * current text, for a tool that rewrites the whole memory). Keyed by
   * top-level parameter name.
   */
  fill?: Record<string, unknown>;
}

/** The choices for one field. */
export interface ToolFieldChoices {
  options: ToolFieldChoice[];
  /** The field also takes a value that is not on the list (a new file's path, a name typed by hand). */
  allowCustom: boolean;
  /** Said when the list is empty, in place of a bare "nothing to choose". */
  emptyNote?: string;
  /** Said beside the list when part of what it is drawn from could not be read. */
  unreadNote?: string;
  /** More exist than are listed; typing the value by hand still works when `allowCustom`. */
  truncated?: boolean;
  /**
   * Top-level parameters these options were computed from (a file list
   * depends on the store chosen): when one changes, the dialog asks again.
   */
  dependsOn?: string[];
}

/**
 * A tool's choices, keyed by field path: a top-level parameter name
 * (`ref`, `refs` — an array field takes several), or `name[].field` for a
 * field of each row of an array of objects (`operations[].item_id`).
 */
export type ToolFormChoices = Record<string, ToolFieldChoices>;

/** The path of a row field inside an array-of-objects parameter. */
export function rowFieldPath(arrayKey: string, field: string): string {
  return `${arrayKey}[].${field}`;
}
