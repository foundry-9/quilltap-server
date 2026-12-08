/**
 * A constant only the runtime entry carries. `quilltap plugins validate`
 * looks for it in a built plugin to warn that the runtime was bundled inline
 * instead of marked external and lent by the host.
 *
 * @module @quilltap/plugin-sdk/runtime/marker
 */

export const SDK_RUNTIME_MARKER = 'quilltap-plugin-sdk-runtime:a7c3e1f9';
