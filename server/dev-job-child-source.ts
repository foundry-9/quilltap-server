/**
 * Which saved files can change what the job child runs, for `server/dev.mts`'s
 * restart of the child on a code change (docs/developer/features/v5-0-server.md
 * §5.7, the contract's point 5).
 *
 * The child is `lib/background-jobs/child/child-entry.ts`, in the
 * orchestration layer of the layer map (`architecture/layers.json`). The layer
 * ratchet (`__tests__/unit/architecture/layering.test.ts`) fails on any import
 * — static, lazy or `require` — that points to a higher layer and is not a
 * recorded debt in `architecture/baseline.json`, and no recorded debt points
 * into the `ui` layer. So nothing the child loads is in the `ui` layer, and a
 * save there (the client's hooks, keyboard shortcuts, toasts) never needs a
 * restart. `__tests__/unit/server/dev-job-child-source.test.ts` holds both
 * halves of that argument: this resolver agrees with the ratchet's, and the
 * baseline has no edge into `ui`.
 *
 * Everything else under `lib/` and `migrations/` counts: the child's graph
 * below the `ui` layer is most of `lib/`, and much of it loads lazily, per job
 * type, so a narrower list would have to be the child's live module list.
 *
 * `server/dev.mts` imports this module through the module runner at each
 * batch of changes, so an edit here or to the layer map applies at once.
 */

import layerMap from '../architecture/layers.json';

/** TypeScript source under the roots the child loads from. */
const CHILD_ROOTS = /^(?:lib|migrations)\/.+\.tsx?$/;

/** The layer the child's entry is in; nothing above it is reachable. */
const NEVER_LOADED_LAYER = 'ui';

/** A layer-map glob (`**`, `*`) as an anchored regular expression, as the ratchet reads it. */
function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') {
        out += '(?:.*/)?';
        i += 2;
      } else {
        out += '.*';
        i += 1;
      }
    } else if (c === '*') {
      out += '[^/]*';
    } else {
      out += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

const PATH_RULES = layerMap.pathRules.map((rule) => ({ re: globToRegExp(rule.glob), layer: rule.layer }));

const LIB_ENTRY_LAYER = new Map<string, string>(
  Object.entries(layerMap.lib as Record<string, string[]>).flatMap(([layer, entries]) =>
    entries.map((entry): [string, string] => [entry, layer]),
  ),
);

/** The layer of a `lib/` file (repo-relative, `/`-separated), or null for anything else. */
export function libLayerOf(rel: string): string | null {
  for (const rule of PATH_RULES) if (rule.re.test(rel)) return rule.layer;
  const parts = rel.split('/');
  if (parts[0] !== 'lib' || parts.length < 2) return null;
  return LIB_ENTRY_LAYER.get(parts[1]) ?? null;
}

/**
 * True when a change to `rel` (repo-relative, `/`-separated) may change code
 * the job child has loaded or will load, so the child must be restarted.
 */
export function jobChildMayLoad(rel: string): boolean {
  if (!CHILD_ROOTS.test(rel)) return false;
  return libLayerOf(rel) !== NEVER_LOADED_LAYER;
}
