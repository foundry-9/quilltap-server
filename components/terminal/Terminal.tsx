'use client';

import { useEffect, useRef, useState } from 'react';
import { useTerminalSession } from '@/hooks/useTerminalSession';
import { getTerminalTheme, moveFocusOutOf, sessionEndedLine } from '@/lib/ui/terminal/surface';
import '@xterm/xterm/css/xterm.css';

interface TerminalProps {
  sessionId: string;
  className?: string;
  rows?: number;
  cols?: number;
  fontSize?: number;
  onClose?: () => void;
}

/**
 * xterm.js terminal component with WebSocket integration
 *
 * Lazily imports xterm packages to avoid SSR issues. Applies theme from
 * CSS variables (--qt-terminal-bg, --qt-terminal-fg, etc).
 * Manages ResizeObserver for responsive resizing.
 */
export function Terminal({
  sessionId,
  className = '',
  rows = 24,
  cols = 80,
  fontSize = 13,
  onClose,
}: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<any>(null);
  const fitAddonRef = useRef<any>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const initStartedRef = useRef(false);

  const session = useTerminalSession(sessionId);
  const [initialized, setInitialized] = useState(false);

  // Keep a ref to the latest session so closures inside long-lived xterm
  // listeners always reach the current callbacks.
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  // Initialize xterm on mount (lazy import to avoid SSR).
  // Ref-guarded so React StrictMode's double-invoke (and any in-flight render)
  // can't double-attach two xterm instances into the same container.
  useEffect(() => {
    if (initStartedRef.current || !containerRef.current) {
      return;
    }
    initStartedRef.current = true;

    let cancelled = false;
    let createdTerm: any = null;
    let createdObserver: ResizeObserver | null = null;

    (async () => {
      const { Terminal: XTermTerminal } = await import('@xterm/xterm');
      const { FitAddon } = await import('@xterm/addon-fit');
      const { WebLinksAddon } = await import('@xterm/addon-web-links');
      const { SerializeAddon } = await import('@xterm/addon-serialize');

      if (cancelled || !containerRef.current) return;

      const theme = getTerminalTheme();

      const term = new XTermTerminal({
        rows,
        cols,
        fontSize,
        theme,
        scrollback: 1000,
        rightClickSelectsWord: true,
      });

      const fitAddon = new FitAddon();
      const webLinksAddon = new WebLinksAddon();
      const serializeAddon = new SerializeAddon();

      term.loadAddon(fitAddon);
      term.loadAddon(webLinksAddon);
      term.loadAddon(serializeAddon);

      // xterm 6 removed the canvas renderer, and @xterm/addon-canvas was
      // retired with it (its last release still peers on xterm ^5). The DOM
      // renderer is the supported default now.

      if (cancelled || !containerRef.current) {
        try { term.dispose(); } catch { /* noop */ }
        return;
      }

      term.open(containerRef.current);
      // The shell needs Tab, so xterm keeps it — which would trap a keyboard
      // user inside the terminal (WCAG 2.1.2). F6 / Shift+F6, the browser's
      // own "next pane" key, steps focus out to the next / previous control.
      term.attachCustomKeyEventHandler((event: KeyboardEvent) => {
        if (event.key !== 'F6' || event.type !== 'keydown') return true;
        event.preventDefault();
        moveFocusOutOf(containerRef.current, event.shiftKey ? -1 : 1);
        return false;
      });
      try { fitAddon.fit(); } catch { /* noop */ }
      try { term.focus(); } catch { /* noop */ }

      termRef.current = term;
      fitAddonRef.current = fitAddon;
      createdTerm = term;

      // Setup ResizeObserver for responsive fitting. We avoid closing over
      // `session` here so its identity changes don't matter; the resize call
      // routes through the latest send via the ref-stable callback.
      const observer = new ResizeObserver(() => {
        if (fitAddonRef.current && termRef.current) {
          try {
            fitAddonRef.current.fit();
            sessionRef.current?.resize(termRef.current.cols, termRef.current.rows);
          } catch {
            // Ignore resize errors during layout thrashing
          }
        }
      });
      observer.observe(containerRef.current);
      resizeObserverRef.current = observer;
      createdObserver = observer;

      setInitialized(true);
    })().catch(() => {
      // Swallow init errors — the next mount can retry by clearing the ref
      initStartedRef.current = false;
    });

    return () => {
      cancelled = true;
      if (createdObserver) {
        try { createdObserver.disconnect(); } catch { /* noop */ }
      }
      if (createdTerm) {
        try { createdTerm.dispose(); } catch { /* noop */ }
      }
      if (resizeObserverRef.current === createdObserver) {
        resizeObserverRef.current = null;
      }
      if (termRef.current === createdTerm) {
        termRef.current = null;
      }
      initStartedRef.current = false;
    };
  }, [rows, cols, fontSize]);

  // Wire session output → terminal. Stable: reads the live session via ref.
  useEffect(() => {
    if (!initialized || !termRef.current) return;

    const unsubscribe = sessionRef.current.onData((chunk) => {
      termRef.current?.write(chunk);
    });

    return unsubscribe;
  }, [initialized]);

  // Wire xterm input → session. Stable: reads the live session via ref.
  useEffect(() => {
    if (!initialized || !termRef.current) return;

    const disposable = termRef.current.onData((data: string) => {
      sessionRef.current.send(data);
    });

    return () => {
      try { disposable.dispose(); } catch { /* noop */ }
    };
  }, [initialized]);

  // Refocus xterm once we know it's live so the user can type without an
  // extra click after the prompt streams in. Send the size again too: the
  // fit on mount runs before the socket opens, and a resize sent then is
  // dropped, so the shell would keep whatever size it last had (a terminal
  // freshly mounted in a dialog, beside a session another view had sized).
  useEffect(() => {
    if (initialized && session.state === 'live' && termRef.current) {
      try {
        fitAddonRef.current?.fit();
        sessionRef.current?.resize(termRef.current.cols, termRef.current.rows);
      } catch { /* noop */ }
      try { termRef.current.focus(); } catch { /* noop */ }
    }
  }, [initialized, session.state]);

  // Handle session exit
  useEffect(() => {
    if (session.state !== 'exited' || !termRef.current) {
      return;
    }

    termRef.current.write(sessionEndedLine(session.exitInfo));

    // Disable input after exit. This used to poke at `_input`, which is not an
    // xterm field in any version — the guard always short-circuited, so exited
    // sessions stayed typeable. `textarea` is the documented handle.
    const textarea = termRef.current.textarea as HTMLTextAreaElement | undefined;
    if (textarea) {
      textarea.disabled = true;
    }
  }, [session.state, session.exitInfo]);

  return (
    <div className={`relative qt-terminal-surface ${className}`}>
      <div
        ref={containerRef}
        className="w-full h-full"
        data-testid="terminal-container"
      />

      {session.state === 'exited' && onClose && (
        <div className="qt-terminal-closed-badge">
          Closed
        </div>
      )}
    </div>
  );
}
