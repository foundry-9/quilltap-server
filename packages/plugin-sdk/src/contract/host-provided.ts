/**
 * The modules the Quilltap host lends to every plugin.
 *
 * A plugin marks these external when it bundles and the host resolves them
 * to its own copies, before normal resolution, for every plugin it loads,
 * bundled or installed. `zod` is lent with every `zod/…` subpath. The
 * `/testing` entry is never lent: it is for a plugin's own tests.
 *
 * @module @quilltap/plugin-sdk/contract/host-provided
 */

export const HOST_PROVIDED_MODULES = [
  '@quilltap/plugin-sdk',
  '@quilltap/plugin-sdk/runtime',
  '@quilltap/plugin-sdk/openai-compatible',
  'zod',
] as const;

/** One of {@link HOST_PROVIDED_MODULES}. */
export type HostProvidedModule = (typeof HOST_PROVIDED_MODULES)[number];

/** Whether the host lends this module request (`zod/v4` counts as `zod`). */
export function isHostProvidedModule(request: string): boolean {
  if ((HOST_PROVIDED_MODULES as readonly string[]).includes(request)) return true;
  return request.startsWith('zod/');
}
