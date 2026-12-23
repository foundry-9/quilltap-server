/**
 * Sends the turn manager's warnings to the server's log. Imported for its
 * effect by `./room-characters`, the module of the barrel only the server
 * runs, so every server path that imports the turn manager has it. A browser
 * has no server log: there the console keeps them.
 */

import { setTurnManagerLogger } from './logger';

if (typeof window === 'undefined') {
  setTurnManagerLogger({
    // Too many to keep: the turn manager's debug lines have never been logged.
    debug: () => {},
    warn: (message, data) => void import('@/lib/logger').then(({ logger }) => logger.warn(message, data)),
  });
}
