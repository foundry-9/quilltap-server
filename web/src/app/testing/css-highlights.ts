/**
 * A stand-in for the CSS Custom Highlight API, which jsdom does not have:
 * `Highlight` and `CSS.highlights`, recording what a plugin paints.
 *
 * `installFakeHighlights()` in a `beforeEach`, the returned `remove()` in the
 * `afterEach`.
 */
export class FakeHighlight {
  readonly ranges: Range[];
  priority = 0;

  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

export interface FakeHighlights {
  /** What is painted now, by highlight name. */
  registry: Map<string, FakeHighlight>;
  /** The text under each range of one name, in the order it was painted. */
  text(name: string): string[];
  remove(): void;
}

export function installFakeHighlights(): FakeHighlights {
  const scope = globalThis as unknown as { Highlight?: unknown; CSS?: object };
  const hadHighlight = 'Highlight' in scope;
  const previousHighlight = scope.Highlight;
  const hadCss = scope.CSS !== undefined;
  const registry = new Map<string, FakeHighlight>();

  scope.Highlight = FakeHighlight;
  if (!hadCss) scope.CSS = {};
  Object.defineProperty(scope.CSS, 'highlights', { value: registry, configurable: true });

  return {
    registry,
    text: (name) => (registry.get(name)?.ranges ?? []).map((range) => range.toString()),
    remove: () => {
      if (hadHighlight) scope.Highlight = previousHighlight;
      else delete scope.Highlight;
      if (hadCss) delete (scope.CSS as { highlights?: unknown }).highlights;
      else delete scope.CSS;
    },
  };
}
