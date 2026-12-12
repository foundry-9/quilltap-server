/**
 * A constant only the runtime entry carries. `quilltap plugins validate`
 * looks for it in a built plugin to warn that the runtime was bundled inline
 * instead of marked external and lent by the host.
 *
 * A bundler drops a constant nothing uses, so a constant alone never reached
 * a bundle (#574). {@link carryRuntimeMarker}, which writes it to the global
 * object (a side effect no bundler removes), is called by the runtime's
 * doors that a plugin calls when it loads or fails — the plugin logger
 * (`createPluginLogger`, which the provider and search kits, the
 * OpenAI-compatible base class and the other helpers log through) and
 * `pluginError` — so any bundle that inlines them keeps the marker. From SDK
 * 1.1.0; a bundle that inlined 1.0.0 does not carry it.
 *
 * @module @quilltap/plugin-sdk/runtime/marker
 */

export const SDK_RUNTIME_MARKER = 'quilltap-plugin-sdk-runtime:a7c3e1f9';

/**
 * Where {@link carryRuntimeMarker} leaves the marker: a registered symbol on
 * `globalThis`, so it collides with no other name and no `for…in` over the
 * global object meets it. Nothing reads it.
 */
const MARKER_GLOBAL = Symbol.for('quilltap.plugin-sdk.runtime-marker');

/**
 * Leave the marker on `globalThis`, so a bundle that inlines the caller keeps
 * it. A bundler or the SDK's own build (tsup, whose tree-shaking drops a call
 * that does nothing) keeps a write to the global object; it is made for what
 * it keeps in a bundle, and nothing reads it.
 *
 * @internal Not exported from `/runtime`.
 */
export function carryRuntimeMarker(): void {
  (globalThis as Record<symbol, unknown>)[MARKER_GLOBAL] = SDK_RUNTIME_MARKER;
}
