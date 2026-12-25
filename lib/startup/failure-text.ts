/**
 * What the start-up screen says of a start-up that failed. It is read before
 * the instance is unlocked and by whoever can reach the server, so it keeps
 * the reason and the step, names no place on disk, and sends the operator to
 * the log, where the caller has written the whole error.
 */

import { publicErrorMessage } from '@/lib/public-error-text';

export function startupFailureText(error: unknown, step: string): string {
  const reason = publicErrorMessage(error).trim();
  const sentence = /[.!?=]$/.test(reason) ? reason : `${reason}.`;
  const where = `Start-up stopped at the step "${step}".`;
  return /\blogs?\b/i.test(reason) ? `${sentence} ${where}` : `${sentence} ${where} The server's log has the full account.`;
}
