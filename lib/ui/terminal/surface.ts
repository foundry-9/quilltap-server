/**
 * The parts of the terminal surface that draw nothing: the xterm theme read
 * from the `--qt-terminal-*` variables, the F6 way out, and the closing line.
 * Shared by the React and the Angular terminal.
 *
 * @module lib/ui/terminal/surface
 */

// Type-only, so it is erased at compile time and doesn't pull xterm in.
import type { ITheme } from '@xterm/xterm';

import type { ExitInfo } from './session';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Move keyboard focus to the first focusable control after (direction 1) or
 * before (direction -1) `container`, skipping everything inside it — xterm's
 * own hidden textarea included.
 */
export function moveFocusOutOf(container: HTMLElement | null, direction: 1 | -1): void {
  if (!container) return;
  const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !container.contains(el) && el.offsetParent !== null,
  );
  const target = direction === 1
    ? all.find((el) => container.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    : [...all].reverse().find((el) => container.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING);
  if (target) target.focus();
  else (document.activeElement as HTMLElement | null)?.blur();
}

// The ITheme annotation is load-bearing. Without it the returned object is
// inferred, assigned to a variable, and only then handed to the Terminal
// constructor — and TypeScript skips excess-property checks on variables. That
// is how the pre-6.0 `selection` key survived here silently after xterm renamed
// it. Annotating the return type makes any unknown key a build error.
export function getTerminalTheme(): ITheme {
  if (typeof document === 'undefined') {
    // SSR fallback
    return {};
  }

  const root = document.documentElement;
  const style = getComputedStyle(root);

  const getColor = (variable: string): string => {
    const val = style.getPropertyValue(variable).trim();
    return val || '#000000';
  };

  // Optional keys must stay undefined when a theme doesn't set them: xterm
  // derives sensible values from our themed background/foreground (the slider
  // colors default to foreground at 20/40/50% opacity), whereas getColor's
  // black fallback would paint them a hard #000.
  const optionalColor = (variable: string): string | undefined => {
    return style.getPropertyValue(variable).trim() || undefined;
  };

  return {
    background: getColor('--qt-terminal-bg'),
    foreground: getColor('--qt-terminal-fg'),
    cursor: getColor('--qt-terminal-cursor'),
    // xterm 6 renamed `selection` to `selectionBackground`. The old key is
    // silently ignored, which drops every theme's selection color.
    selectionBackground: getColor('--qt-terminal-selection'),
    cursorAccent: optionalColor('--qt-terminal-cursor-accent'),
    selectionForeground: optionalColor('--qt-terminal-selection-fg'),
    selectionInactiveBackground: optionalColor('--qt-terminal-selection-inactive'),
    scrollbarSliderBackground: optionalColor('--qt-terminal-scrollbar'),
    scrollbarSliderHoverBackground: optionalColor('--qt-terminal-scrollbar-hover'),
    scrollbarSliderActiveBackground: optionalColor('--qt-terminal-scrollbar-active'),
    black: getColor('--qt-terminal-ansi-black'),
    red: getColor('--qt-terminal-ansi-red'),
    green: getColor('--qt-terminal-ansi-green'),
    yellow: getColor('--qt-terminal-ansi-yellow'),
    blue: getColor('--qt-terminal-ansi-blue'),
    magenta: getColor('--qt-terminal-ansi-magenta'),
    cyan: getColor('--qt-terminal-ansi-cyan'),
    white: getColor('--qt-terminal-ansi-white'),
    brightBlack: getColor('--qt-terminal-ansi-bright-black'),
    brightRed: getColor('--qt-terminal-ansi-bright-red'),
    brightGreen: getColor('--qt-terminal-ansi-bright-green'),
    brightYellow: getColor('--qt-terminal-ansi-bright-yellow'),
    brightBlue: getColor('--qt-terminal-ansi-bright-blue'),
    brightMagenta: getColor('--qt-terminal-ansi-bright-magenta'),
    brightCyan: getColor('--qt-terminal-ansi-bright-cyan'),
    brightWhite: getColor('--qt-terminal-ansi-bright-white'),
  };
}

/** The line written into the terminal when its session ends. */
export function sessionEndedLine(exitInfo: ExitInfo | null): string {
  const code = exitInfo?.code ?? 'unknown';
  const signal = exitInfo?.signal;
  return signal ? `\r\n[session ended — signal ${signal}]\r\n` : `\r\n[session ended — exit code ${code}]\r\n`;
}
