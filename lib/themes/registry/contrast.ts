/**
 * Theme token registry — the contrast pairs.
 *
 * Each pair names a foreground token, the background token it is drawn on
 * and a kind: `text` must reach 4.5:1, `non-text` (focus rings and other
 * parts that are not words) 3:1 — WCAG 2.2 AA, in light and in dark. The
 * engine's `checkContrast` (`lib/themes/engine/contrast.ts`) measures them;
 * the editor, `quilltap themes validate` and `scripts/check-theme-contrast.ts`
 * report them. Data, not code: add a pair here and every reader picks it up.
 * A test fails if a pair names a token the registry does not have.
 *
 * Framework-free: importable by the server, the client and scripts.
 *
 * @module themes/registry/contrast
 */

export type ContrastKind = 'text' | 'non-text';

export interface ContrastPair {
  /** Stable id (`<foreground>/<background>` with the `--` dropped), used by the exception list. */
  id: string;
  foreground: `--${string}`;
  background: `--${string}`;
  kind: ContrastKind;
}

/** The ratio each kind must reach. */
export const CONTRAST_THRESHOLDS: Readonly<Record<ContrastKind, number>> = { text: 4.5, 'non-text': 3 };

const pair = (foreground: `--${string}`, background: `--${string}`, kind: ContrastKind = 'text'): ContrastPair => ({
  id: `${foreground.slice(2)}/${background.slice(2)}`,
  foreground,
  background,
  kind,
});

const onOwnSurface = (base: string): ContrastPair => pair(`--theme-${base}-foreground`, `--theme-${base}`);

const BADGES = [
  'primary', 'secondary', 'character', 'user-character', 'chat', 'tag', 'memory', 'message', 'project', 'related',
  'source-npm', 'source-git', 'wardrobe-top', 'wardrobe-bottom', 'wardrobe-footwear', 'wardrobe-accessories',
  'wardrobe-hair', 'wardrobe-shared', 'capability',
] as const;

export const CONTRAST_PAIRS: readonly ContrastPair[] = [
  // ---- colors: page text and each surface's own foreground
  pair('--theme-foreground', '--theme-background'),
  ...(['card', 'popover', 'primary', 'secondary', 'accent', 'destructive', 'success', 'warning', 'info', 'chat-user'] as const).map(onOwnSurface),
  // muted text on the surfaces it is used on
  pair('--theme-muted-foreground', '--theme-background'),
  pair('--theme-muted-foreground', '--theme-card'),
  pair('--theme-muted-foreground', '--theme-muted'),
  // the focus ring
  pair('--theme-ring', '--theme-background', 'non-text'),
  pair('--theme-ring', '--theme-card', 'non-text'),
  // a focused control on a filled surface: a hovered menu item, a selected tab, the sidebar
  pair('--theme-ring', '--theme-accent', 'non-text'),
  pair('--theme-ring', '--theme-secondary', 'non-text'),
  pair('--theme-ring', '--theme-sidebar-background', 'non-text'),
  // the hairline edge of cards, panels and dividers
  pair('--theme-border', '--theme-background', 'non-text'),
  pair('--theme-border', '--theme-card', 'non-text'),
  // a form field's edge, which is what identifies it (SC 1.4.11)
  pair('--qt-input-border', '--theme-background', 'non-text'),
  pair('--qt-input-border', '--theme-card', 'non-text'),
  // ---- sidebar
  pair('--theme-sidebar-foreground', '--theme-sidebar-background'),
  pair('--theme-sidebar-muted', '--theme-sidebar-background'),
  pair('--theme-sidebar-accent-foreground', '--theme-sidebar-accent'),
  // ---- status: alert text on the alert's tinted surface
  ...(['success', 'warning', 'error', 'info'] as const).map((s) => pair(`--qt-alert-${s}-fg`, `--qt-alert-${s}-bg`)),
  pair('--qt-warning-box-fg', '--qt-warning-box-bg'),
  // ---- buttons whose colours are their own tokens
  pair('--qt-button-destructive-fg', '--qt-button-destructive-bg'),
  pair('--qt-rp-button-ooc-fg', '--qt-rp-button-ooc-bg'),
  // ---- category: badge text on the badge's tinted surface
  ...BADGES.map((b) => pair(`--qt-badge-${b}-fg`, `--qt-badge-${b}-bg`)),
  // the project colour is also drawn as plain text on the page
  pair('--theme-category-project-foreground', '--theme-background'),
  pair('--theme-category-project-foreground', '--theme-card'),
  // ---- chat surfaces
  pair('--qt-chat-user-fg', '--qt-chat-user-bg'),
  pair('--qt-chat-assistant-fg', '--qt-chat-assistant-bg'),
  pair('--qt-chat-whisper-fg', '--qt-chat-whisper-bg'),
  pair('--qt-chat-whisper-label-fg', '--qt-chat-whisper-bg'),
  pair('--qt-chat-silent-fg', '--qt-chat-silent-bg'),
  pair('--qt-chat-silent-label-fg', '--qt-chat-silent-bg'),
  pair('--qt-chat-wardrobe-fg', '--qt-chat-wardrobe-bg'),
  pair('--qt-chat-wardrobe-label-fg', '--qt-chat-wardrobe-bg'),
  pair('--qt-chat-system-bar-fg', '--qt-chat-system-bar-bg'),
  // the Call Board's title, on its header (the sidebar's surface)
  pair('--qt-call-board-heading-fg', '--qt-chat-sidebar-bg'),
  // ---- roleplay chips
  ...([1, 2, 3, 4] as const).map((n) => pair(`--theme-roleplay-chip-${n}-foreground`, `--theme-roleplay-chip-${n}`)),
  // ---- highlighted source (the code editor) on the code surface
  pair('--qt-code-fg', '--qt-code-bg'),
  ...(['comment', 'keyword', 'string', 'number', 'property', 'selector', 'function', 'punctuation'] as const).map((t) => pair(`--qt-code-token-${t}`, '--qt-code-bg')),
  // the code editor's problem marks (graphics with a text alternative)
  ...(['destructive', 'warning', 'info'] as const).map((s) => pair(`--theme-${s}`, '--qt-code-bg', 'non-text')),
  // ---- links
  pair('--qt-link-color', '--theme-background'),
  pair('--qt-link-color', '--theme-card'),
];
