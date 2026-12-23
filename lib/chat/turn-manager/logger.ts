/**
 * Turn Manager Logger
 *
 * The turn manager runs in the browser too, where the server's logger (which
 * imports `fs`) cannot go. So its modules log here, to a sink: silent for
 * debug and the console for warnings until {@link setTurnManagerLogger} is
 * given another. `./server-logger` gives it the server's.
 */

import { processSingleton } from '@/lib/utils/process-singleton';

export interface TurnManagerLogger {
  debug: (message: string, data?: Record<string, unknown>) => void;
  warn: (message: string, data?: Record<string, unknown>) => void;
}

const sink = processSingleton<{ current: TurnManagerLogger }>('chat.turnManagerLogger', () => ({
  current: {
    debug: () => {},
    warn: (message, data) => console.warn(`[Turn Manager] ${message}`, data),
  },
}));

export function setTurnManagerLogger(next: TurnManagerLogger): void {
  sink.current = next;
}

export const turnManagerLogger: TurnManagerLogger = {
  debug: (message, data) => sink.current.debug(message, data),
  warn: (message, data) => sink.current.warn(message, data),
};
