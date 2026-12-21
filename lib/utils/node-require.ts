/**
 * Node's own `require`, for the few places that need one: loading a plugin
 * from disk, and reading a file an external package ships (its
 * `package.json`). The server's source is ES modules run by Vite's module
 * runner or bundled by Rolldown (docs/developer/features/v5-0-server.md §5.7,
 * §5.8), where a bare `require` does not exist; a `require` of anything else
 * is an `import`.
 *
 * **Rooted at the working directory, not at this file.** The same module is
 * loaded by Vite's runner, the Rolldown bundle, tsx, Jest, Next's webpack
 * build of the pages and the CLI's esbuild bundles. `import.meta.url` is a
 * file URL in the first four, the build machine's path in webpack's output
 * (bug 178) and empty in a CommonJS esbuild bundle, so a require made from it
 * would resolve from the wrong place in two of them. The working directory is
 * the app root wherever Quilltap runs (the repository in development, the
 * tarball's root, `/app` in Docker), which is where the packages it asks for
 * live. A request with an absolute path, or with `paths` given, does not
 * depend on it at all.
 *
 * Pure: Node built-ins only, so the CLI's plugin kit can bundle it.
 *
 * @module utils/node-require
 */

import { createRequire } from 'node:module';
import { join } from 'node:path';

/** A `require` that resolves as code in the app root's own folder would. */
export const nodeRequire: NodeRequire = createRequire(join(process.cwd(), 'package.json'));
