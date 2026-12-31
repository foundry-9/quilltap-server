/**
 * The items of a JSON list kept in a column, for SQL: `json_each` raises an error on
 * text that is not JSON, and one damaged row then fails the statement for every other.
 * It also walks what is JSON and no list, which no reader of the column takes for one.
 * The list of either row counts as empty.
 *
 * @module database/backends/sqlite/json-list
 */

/** Whether a column's text is a JSON list. The CASE keeps `json_type` off text that is not JSON; `column` is SQL, not a value. */
export const isJsonList = (column: string): string =>
  `(CASE WHEN json_valid(${column}) THEN json_type(${column}) = 'array' ELSE 0 END)`;

/** `json_each` over a list column, as a table expression. */
export const jsonItems = (column: string): string =>
  `json_each(CASE WHEN ${isJsonList(column)} THEN ${column} ELSE '[]' END)`;
