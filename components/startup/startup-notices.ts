/**
 * One-shot startup notices.
 *
 * The module lives in `lib/ui/startup/startup-notices.ts`, which the Angular
 * app shares (5.0 port, spec 2 §5.4); this file re-exports it for the React
 * notifiers.
 */

export { createStartupNotifier } from '@/lib/ui/startup/startup-notices'
export type { StartupNoticesConfig } from '@/lib/ui/startup/startup-notices'
