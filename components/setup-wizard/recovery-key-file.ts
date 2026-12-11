/**
 * The text file the first-run key screen offers as **Download as file**.
 *
 * Built in the browser from the key already on screen; nothing here makes a
 * request or keeps a copy. The two lines above the key say what it is for a
 * reader who finds the file long after, without naming a path or a person.
 */

export const RECOVERY_KEY_FILE_NAME = 'quilltap-recovery-key.txt'

/** The local calendar date as YYYY-MM-DD: the same in every locale. */
function calendarDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The file's text: what it is, when it was made, what it recovers, then the key. */
export function recoveryKeyFileText(key: string, createdAt: Date): string {
  const created = calendarDate(createdAt)
  return [
    `Quilltap recovery key, created ${created}.`,
    "It recovers this Quilltap's data if its passphrase or its key file (quilltap.dbkey) is lost. See Database Protection in Quilltap's help.",
    '',
    key,
    '',
  ].join('\n')
}
