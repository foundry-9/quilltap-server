/**
 * Keyboard activation for an element given `role="button"` (WCAG 2.1.1). The
 * function lives in `lib/ui/activate-on-key.ts`, one copy for the React UI and
 * the Angular app (5.0 port, phase A4); this file keeps the React import path.
 *
 * @example
 * <span role="button" tabIndex={0} onKeyDown={activateOnKey}>{name}</span>
 *
 * @module components/ui/activate-on-key
 */

export { activateOnKey } from '@/lib/ui/activate-on-key'
