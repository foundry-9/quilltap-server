import { InjectionToken } from '@angular/core';
import type { FitAddon } from '@xterm/addon-fit';
import type { WebLinksAddon } from '@xterm/addon-web-links';
import type { Terminal } from '@xterm/xterm';

/** The parts of xterm a terminal is built from. */
export interface XtermParts {
  Terminal: typeof Terminal;
  FitAddon: typeof FitAddon;
  WebLinksAddon: typeof WebLinksAddon;
}

/**
 * Fetches xterm when the first terminal is shown, so it is in no other
 * surface's bundle. A spec provides its own: xterm needs a real browser.
 */
export const XTERM_LOADER = new InjectionToken<() => Promise<XtermParts>>('qt xterm loader', {
  providedIn: 'root',
  factory: () => async () => {
    const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
      import('@xterm/xterm'),
      import('@xterm/addon-fit'),
      import('@xterm/addon-web-links'),
    ]);
    return { Terminal, FitAddon, WebLinksAddon };
  },
});
