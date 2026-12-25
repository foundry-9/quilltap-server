/**
 * The port the server listens on, read from `PORT` in one place.
 *
 * `server/main.ts` listens on it, the instance lock records it (where the CLI
 * finds a running server) and the Almanack prints it, so the three agree.
 */

/** The port used when `PORT` is unset or blank. */
export const DEFAULT_PORT = 3000;

/**
 * The port `PORT` names, or {@link DEFAULT_PORT} when it is unset or blank
 * (`PORT=${PORT}` in a Compose file, with the variable unset, sets it to an
 * empty string). Undefined when it holds anything that is not a port from 1
 * to 65535. 0 is refused too: it asks the system for a random port, which
 * nobody could find.
 */
export function resolveListeningPort(raw: string | undefined = process.env.PORT): number | undefined {
  const setting = raw?.trim();
  if (!setting) return DEFAULT_PORT;
  const port = Number(setting);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}
