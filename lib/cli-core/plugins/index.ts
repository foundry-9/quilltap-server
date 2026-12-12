/**
 * The CLI's plugin kit: the code behind `quilltap plugins create`, `validate`
 * and `link` (refactor-4-17-plugin-contract.md §5.10).
 *
 * `scripts/build-cli-core.mjs` bundles this entry into
 * `packages/quilltap/lib/plugin-kit.generated.js`, beside the instance core,
 * under the same rules: this file holds only `export … from` lines, every file
 * the bundle may contain is listed in `inputs.json` beside it, and the build
 * and `__tests__/unit/cli/cli-core-purity.test.ts` fail when what it reaches
 * differs from that list. A reached module imports only Node built-ins and
 * other reached modules. The plugin SDK is never bundled: the check loads the
 * SDK the plugin is lent, from the checkout or the plugin's `node_modules`.
 *
 * After changing anything this reaches, run `npm run build:cli-core`.
 *
 * @module cli-core/plugins
 */

// The check a plugin folder is held to, through the host's own module loader.
export { checkPlugin, findQuilltapCheckout, formatIssuePath } from '@/lib/cli-core/plugins/check';

// The files a new plugin starts from, and the names it is given.
export {
  PLUGIN_KINDS,
  TEMPLATE_DEV_DEPENDENCIES,
  isPluginName,
  pluginFolderName,
  pluginNameFromFolder,
  pluginTemplateFiles,
} from '@/lib/cli-core/plugins/templates';
