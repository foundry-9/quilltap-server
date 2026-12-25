/**
 * Shared, client-safe diagram configuration for markdown pipelines.
 *
 * A diagram lives in one of two forms, and both keep only its source text:
 *
 *   - a fenced code block in one of the languages below, inside Markdown (a
 *     Salon message, a document), which renders as a diagram instead of as code
 *     (see `web/src/app/surfaces/document/diagrams/`);
 *   - a file of its own in a document store (`flow.mmd`, `graph.dot`,
 *     `logo.svg`), a text document like any other, which the doc tools read
 *     and edit and Document Mode renders (#768).
 *
 * This module is the single source of truth for which fence languages and
 * which file extensions count as diagrams, and for the two values a
 * character's `diagramStyle` may take. It is pure: no DOM, no imports, safe on
 * the server and in the client bundle.
 */

/** Fence language → the engine that draws it. Keys are lower-case. */
export const DIAGRAM_LANGUAGES = {
  mermaid: 'mermaid',
  dot: 'graphviz',
  graphviz: 'graphviz',
  svg: 'svg',
} as const;

export type DiagramEngine = (typeof DIAGRAM_LANGUAGES)[keyof typeof DIAGRAM_LANGUAGES];

/**
 * How a character's diagrams look. `handDrawn` sketches Mermaid (its own
 * hand-drawn look) and Graphviz (re-drawn with rough.js); `clean` leaves both
 * as their engines drew them. Raw SVG ignores the style.
 */
export const DIAGRAM_STYLES = ['handDrawn', 'clean'] as const;

export type DiagramStyle = (typeof DIAGRAM_STYLES)[number];

/** What an absent (or unrecognized) `diagramStyle` reads as. */
export const DEFAULT_DIAGRAM_STYLE: DiagramStyle = 'handDrawn';

/**
 * Read a stored `diagramStyle` leniently: `properties.json` is hand-editable,
 * so anything that isn't one of the two known values reads as the default
 * rather than failing the strict parse and hollowing every managed field.
 */
export function diagramStyleOrDefault(value: unknown): DiagramStyle {
  return value === 'handDrawn' || value === 'clean' ? value : DEFAULT_DIAGRAM_STYLE;
}

/** The engine for a fence language, or null when the fence is ordinary code. */
export function diagramEngineFor(language: string | null | undefined): DiagramEngine | null {
  if (!language) return null;
  const key = language.trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(DIAGRAM_LANGUAGES, key)
    ? DIAGRAM_LANGUAGES[key as keyof typeof DIAGRAM_LANGUAGES]
    : null;
}

/**
 * Engine → the file extensions a diagram file of that engine takes, lower-case
 * with the leading dot. Keyed by engine, so an engine added to
 * {@link DIAGRAM_LANGUAGES} does not compile until it has its extensions. This
 * is the one list of diagram file extensions (a grep-test keeps a second one
 * from appearing); the text-file door (`lib/mount-index/text-file-types.ts`)
 * reads it.
 */
export const DIAGRAM_FILE_EXTENSIONS: Readonly<Record<DiagramEngine, readonly string[]>> = {
  mermaid: ['.mmd', '.mermaid'],
  graphviz: ['.dot', '.gv'],
  svg: ['.svg'],
};

/** Every diagram file extension, lower-case with the leading dot. */
export const DIAGRAM_EXTENSIONS: readonly string[] = Object.values(DIAGRAM_FILE_EXTENSIONS).flat();

/** A path's extension, lower-case with the dot; '' when it has none. Pure (no `path`). */
function extensionOfPath(filePath: string | null | undefined): string {
  const base = (filePath ?? '').split(/[\\/]/).pop() ?? '';
  // Strip a query or fragment, so a URL's `flow.mmd?raw=1` still reads `.mmd`.
  const bare = base.replace(/[?#].*$/, '');
  const dot = bare.lastIndexOf('.');
  return dot > 0 ? bare.slice(dot).toLowerCase() : '';
}

/**
 * The engine that draws a diagram file, from its path's extension (a store
 * path, a file name or a URL), or null when the file is not a diagram file.
 */
export function diagramEngineForPath(filePath: string | null | undefined): DiagramEngine | null {
  const ext = extensionOfPath(filePath);
  if (!ext) return null;
  for (const engine of Object.keys(DIAGRAM_FILE_EXTENSIONS) as DiagramEngine[]) {
    if (DIAGRAM_FILE_EXTENSIONS[engine].includes(ext)) return engine;
  }
  return null;
}

/** Whether a path names a diagram file (`.svg`, `.mmd`, `.mermaid`, `.dot`, `.gv`). */
export function isDiagramFilePath(filePath: string | null | undefined): boolean {
  return diagramEngineForPath(filePath) !== null;
}

/**
 * Whether a Markdown image link may draw a diagram file: a `qtap://` or
 * `http(s)://` target whose path names a diagram file (`![flow](qtap://Notes/flow.mmd)`).
 * Such a link renders as the diagram (#768). A relative target is not one: it
 * needs the document that holds it ({@link isRelativeDiagramLinkTarget}).
 * Neither is a link of any other scheme.
 */
export function isDiagramLinkTarget(src: string | null | undefined): boolean {
  if (!src) return false;
  if (!/^(qtap|https?):\/\//i.test(src.trim())) return false;
  return isDiagramFilePath(src.trim());
}

/**
 * Whether a Markdown image link names a diagram file by a relative path
 * (`![](flow.mmd)`, `![](./flow.mmd)`, `![](../diagrams/flow.svg)`): no scheme,
 * no leading `/`, and a path that names a diagram file. Such a link draws the
 * diagram only where the renderer knows which document holds it, since the
 * path is resolved against that document's folder, inside its own store
 * (#769). Where it does not (a Salon message), the link is left as it is.
 */
export function isRelativeDiagramLinkTarget(src: string | null | undefined): boolean {
  const target = (src ?? '').trim();
  if (!target) return false;
  // A scheme (`https:`, `qtap:`, `data:`, `mailto:`), a protocol-relative or
  // root-relative address, a bare fragment or query, or a Windows-style path.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || /^[/\\#?]/.test(target)) return false;
  return isDiagramFilePath(target);
}

/** Markdown image syntax: `![alt](target …)`, the target up to whitespace or `)`. */
const IMAGE_LINK = /!\[[^\]]*\]\(\s*<?([^\s)>]+)/g;

/**
 * True if the Markdown has an image link that draws a diagram file
 * ({@link isDiagramLinkTarget}). Used, like {@link hasDiagramFence}, to send a
 * message past the pre-rendered fast path to the renderer that draws it.
 */
export function hasDiagramImageLink(markdown: string): boolean {
  if (!markdown || !markdown.includes('![')) return false;
  for (const match of markdown.matchAll(IMAGE_LINK)) {
    if (isDiagramLinkTarget(match[1])) return true;
  }
  return false;
}

/**
 * An opening fence: three or more backticks or tildes, then the info string.
 * Leading whitespace and blockquote markers are allowed generously — saying
 * "yes" to a fence the renderer would not treat as one only costs a full
 * render, while saying "no" to one it would loses the diagram to the
 * pre-rendered fast path. A backtick fence's info string may not contain a
 * backtick (CommonMark), which is also what keeps an inline ``` ```x``` ```
 * span from counting.
 */
const OPENING_FENCE = /^[\s>]*(`{3,}|~{3,})(.*)$/;

/**
 * True if the markdown contains at least one *closed* diagram fence.
 *
 * An unterminated fence never counts, so a message still streaming (whose
 * fence has not closed yet) isn't routed oddly. Fences are matched line by
 * line the way CommonMark matches them — the same ``` and ~~~ families that
 * `MATH_SKIP_PATTERN` in `lib/markdown/math.ts` protects — so a diagram fence
 * quoted inside some other fence is part of that fence's text, not a diagram,
 * and a language mentioned in prose or an inline code span is not a fence.
 */
export function hasDiagramFence(markdown: string): boolean {
  if (!markdown || !/(`{3}|~{3})/.test(markdown)) return false;

  const lines = markdown.split(/\r?\n/);
  let open: { char: string; length: number; isDiagram: boolean } | null = null;

  for (const line of lines) {
    if (open) {
      const closing = new RegExp(`^[\\s>]*\\${open.char}{${open.length},}\\s*$`);
      if (closing.test(line)) {
        if (open.isDiagram) return true;
        open = null;
      }
      continue;
    }

    const match = OPENING_FENCE.exec(line);
    if (!match) continue;
    const fence = match[1];
    const info = match[2];
    if (fence[0] === '`' && info.includes('`')) continue;
    const language = info.trim().split(/\s+/)[0] ?? '';
    open = {
      char: fence[0],
      length: fence.length,
      isDiagram: diagramEngineFor(language) !== null,
    };
  }

  return false;
}
