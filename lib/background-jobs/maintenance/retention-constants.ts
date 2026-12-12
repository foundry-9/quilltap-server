/**
 * Retention windows for the daily maintenance sweep.
 *
 * The windows themselves, the cutoff helper and the raw-row reader for the
 * stale-chat window are in `retention-windows.ts`, which is pure so the npm
 * CLI's core bundle can carry it; they are re-exported here, so
 * server code keeps importing from this module. What stays here is the one
 * read that needs the instance settings: the STALE-CHAT window is
 * user-configurable via `instance_settings['dataRetention']`, and every
 * stale-gated sweep resolves it through `resolveStaleChatDays()` below rather
 * than reading the constant, so the image collapse and cache collapse sweeps
 * always agree on "stale". Conversation-chunk embeddings are NOT stale-gated —
 * they are never cold-tiered, regardless of this window.
 */

import { getDataRetentionSettings } from '@/lib/instance-settings';
import { STALE_CHAT_RETENTION_DAYS } from './retention-windows';

export * from './retention-windows';

/**
 * Resolve the effective stale-chat window in days: the user-configured
 * `dataRetention.staleChatDays` instance setting, falling back to
 * {@link STALE_CHAT_RETENTION_DAYS} when unset or unreadable. Every
 * stale-gated sweep (image collapse, cache collapse) computes its cutoff
 * from this one value so they always agree on "stale".
 */
export async function resolveStaleChatDays(): Promise<number> {
  try {
    const settings = await getDataRetentionSettings();
    return settings.staleChatDays ?? STALE_CHAT_RETENTION_DAYS;
  } catch {
    return STALE_CHAT_RETENTION_DAYS;
  }
}
