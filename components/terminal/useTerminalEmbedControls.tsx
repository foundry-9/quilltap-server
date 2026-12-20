'use client';

import { useRouter, usePathname } from 'next/navigation';
import { useCallback, useEffect, useRef } from 'react';
import { Icon } from '@/components/ui/icon';
import { useTerminalSession } from '@/hooks/useTerminalSession';
import { showErrorToast } from '@/lib/toast';
import { useTerminalModeContext } from '@/components/chat/hooks/useTerminalMode';
import { useWorkspaceOptional } from '@/components/providers/workspace-provider';
import { useWorkspaceTabId } from '@/components/workspace/workspace-tab-context';

/**
 * What a terminal shown from a Salon announcement needs, whether it is drawn
 * inline in the chat (`TerminalEmbed`) or opened from the Call Board in a
 * dialog (`TerminalDialogLauncher`): the session's state, whether the Salon's
 * Terminal Mode pane already shows it, and the pop-out, kill and go-to-pane
 * actions. It also tells the Salon to refresh its transcript when the PTY
 * exits, so Ariel's closing announcement appears.
 */
export function useTerminalEmbedControls(sessionId: string, chatId: string, label?: string | null) {
  const router = useRouter();
  const pathname = usePathname();
  const ws = useWorkspaceOptional();
  // The id of the Salon tab this is rendered inside (null on the legacy
  // route), used to parent the popped-out terminal tab to its conversation.
  const salonTabId = useWorkspaceTabId();
  const session = useTerminalSession(sessionId);
  const terminalModeCtx = useTerminalModeContext();
  const isInTerminalPane =
    terminalModeCtx.terminalMode !== 'normal' &&
    terminalModeCtx.activeTerminalSessionId === sessionId;

  // When the WS reports the PTY has exited, tell the salon page to refresh
  // its message list so the new Ariel close announcement appears. The server
  // closes the socket right after the exit, and the hook reports that close as
  // `error`; the two can land in one render, so the exit record decides.
  const exited = session.state === 'exited' || !!session.exitInfo;
  const exitDispatchedRef = useRef(false);
  useEffect(() => {
    if (!exited || exitDispatchedRef.current) return;
    exitDispatchedRef.current = true;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('quilltap:terminal-exited', {
          detail: { chatId, sessionId },
        }),
      );
    }
  }, [exited, chatId, sessionId]);

  const handleKill = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/terminals/${sessionId}?action=kill`, {
        method: 'POST',
      });

      if (!res.ok) {
        showErrorToast('Failed to terminate session');
      }
    } catch (err) {
      showErrorToast('Failed to terminate session');
      console.error('Kill session error:', err);
    }
  }, [sessionId]);

  const handlePopOut = useCallback(() => {
    // Inside the workspace, open the terminal as its own tab (parented to this
    // Salon) so a route change doesn't remount the workspace and kill the live
    // PTY / any streaming. Elsewhere, the full-page terminal route.
    if (ws && pathname === '/workspace') {
      ws.openTab(
        'terminal',
        { chatId, sessionId },
        salonTabId ? { parentTabId: salonTabId } : undefined,
      );
      return;
    }
    router.push(`/salon/${chatId}/terminal/${sessionId}`);
  }, [ws, pathname, salonTabId, router, chatId, sessionId]);

  const handleFocusPane = useCallback(() => {
    if (typeof document === 'undefined') return;
    const pane = document.querySelector('.qt-doc-pane');
    if (pane && 'scrollIntoView' in pane) {
      try {
        (pane as HTMLElement).scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch {
        // ignore
      }
    }
    const xtermTextarea = pane?.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null;
    xtermTextarea?.focus();
  }, []);

  const title = label || (session.meta ? `Terminal — ${session.meta.shell}` : 'Terminal');

  return { session, exited, isInTerminalPane, handleKill, handlePopOut, handleFocusPane, title };
}

/** The pop-out and kill buttons shown beside a terminal's title. */
export function TerminalEmbedActions({
  exited,
  onPopOut,
  onKill,
}: {
  exited: boolean;
  onPopOut: () => void;
  onKill: () => void;
}) {
  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={onPopOut}
        className="qt-button-icon text-sm"
        title="Pop out"
        aria-label="Pop out the terminal"
      >
        <Icon name="external-link" className="w-4 h-4" />
      </button>

      {!exited && (
        <button
          type="button"
          onClick={onKill}
          className="qt-button-icon text-sm qt-text-destructive opacity-70 hover:opacity-100"
          title="Kill session"
          aria-label="Kill the terminal session"
        >
          <Icon name="close" className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}
