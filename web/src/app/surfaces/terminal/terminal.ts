import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { FitAddon } from '@xterm/addon-fit';
import type { Terminal as XTerm } from '@xterm/xterm';

import { getTerminalTheme, moveFocusOutOf, sessionEndedLine } from '@/lib/ui/terminal/surface';

import { injectTerminalSession } from './terminal-session';
import { XTERM_LOADER } from './xterm-loader';

/** An xterm on the page, with the addon that sizes it to its element. */
interface Surface {
  term: XTerm;
  fit: FitAddon;
}

/** Runs a call xterm may refuse while it is being laid out or taken down. */
function quietly(action: () => void): void {
  try {
    action();
  } catch {
    // Nothing to do: the next resize or focus puts it right.
  }
}

/**
 * A live terminal: xterm.js on a session's socket. The port of `Terminal`
 * (`components/terminal/Terminal.tsx`). It fills its parent, takes its colours
 * from the `--qt-terminal-*` variables as they are when it is drawn, keeps the
 * shell told of its size, and takes the caret once it is connected.
 *
 * Mount it only while it is to be seen (`@if`): each one is a connection to a
 * shell, and closing it leaves the shell running.
 */
@Component({
  selector: 'qt-terminal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block relative qt-terminal-surface h-full w-full' },
  template: `<div #container class="w-full h-full" data-testid="terminal-container"></div>`,
})
export class Terminal {
  readonly sessionId = input.required<string>();

  private readonly container = viewChild.required<ElementRef<HTMLDivElement>>('container');
  private readonly loadXterm = inject(XTERM_LOADER);
  private readonly session = injectTerminalSession(() => this.sessionId());
  private readonly surface = signal<Surface | null>(null);
  private destroyed = false;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));

    afterNextRender(() => {
      this.open().catch((error: unknown) => console.error('The terminal could not be drawn:', error));
    });

    // The shell's output to the screen, and what is typed to the shell. The
    // screen is taken down with them.
    effect((onCleanup) => {
      const surface = this.surface();
      if (!surface) return;
      const { term } = surface;
      const stopOutput = this.session.onData((chunk) => term.write(chunk));
      const typing = term.onData((data) => this.session.send(data));
      const observer = new ResizeObserver(() => this.fit(surface));
      observer.observe(this.container().nativeElement);
      onCleanup(() => {
        observer.disconnect();
        stopOutput();
        quietly(() => typing.dispose());
        quietly(() => term.dispose());
      });
    });

    // Once connected, take the caret, so the person can type without a click.
    // The size is sent again too: the fit on opening may come before the
    // socket is open, and a size sent then is dropped.
    effect(() => {
      const surface = this.surface();
      if (!surface || this.session.state() !== 'live') return;
      this.fit(surface);
      quietly(() => surface.term.focus());
    });

    // The shell has ended: say so, and take no more typing.
    effect(() => {
      const surface = this.surface();
      const exit = this.session.exitInfo();
      if (!surface || !exit) return;
      surface.term.write(sessionEndedLine(exit));
      if (surface.term.textarea) surface.term.textarea.disabled = true;
    });
  }

  private async open(): Promise<void> {
    const { Terminal: XTermTerminal, FitAddon: Fit, WebLinksAddon } = await this.loadXterm();
    if (this.destroyed) return;

    const container = this.container().nativeElement;
    const term = new XTermTerminal({
      rows: 24,
      cols: 80,
      fontSize: 13,
      theme: getTerminalTheme(),
      scrollback: 1000,
      rightClickSelectsWord: true,
    });
    const fit = new Fit();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(container);

    // The shell needs Tab, so xterm keeps it, which would trap a keyboard user
    // inside the terminal (WCAG 2.1.2). F6 and Shift+F6, the browser's own
    // "next pane" key, step focus out to the next or previous control.
    term.attachCustomKeyEventHandler((event) => {
      if (event.key !== 'F6' || event.type !== 'keydown') return true;
      event.preventDefault();
      moveFocusOutOf(container, event.shiftKey ? -1 : 1);
      return false;
    });
    quietly(() => fit.fit());
    quietly(() => term.focus());

    this.surface.set({ term, fit });
  }

  /** Fits the screen to its element and tells the shell. */
  private fit({ term, fit }: Surface): void {
    quietly(() => {
      fit.fit();
      this.session.resize(term.cols, term.rows);
    });
  }
}
