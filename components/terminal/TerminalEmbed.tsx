'use client';

import { Icon } from '@/components/ui/icon';
import { useState, useCallback } from 'react';
import { Terminal } from './Terminal';
import { TerminalEmbedActions, useTerminalEmbedControls } from './useTerminalEmbedControls';

interface TerminalEmbedProps {
  sessionId: string;
  label?: string | null;
  chatId: string;
}

/**
 * Inline terminal message wrapper for Salon chat bubbles
 *
 * Renders a collapsible terminal with header controls (pop-out, kill).
 * Collapse state persists in localStorage.
 */
export function TerminalEmbed({ sessionId, label, chatId }: TerminalEmbedProps) {
  const { session, isInTerminalPane, handleKill, handlePopOut, handleFocusPane, title } =
    useTerminalEmbedControls(sessionId, chatId, label);
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem(`terminalEmbed:${sessionId}:collapsed`) === 'true';
  });

  // Persist collapse state
  const toggleCollapse = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      const key = `terminalEmbed:${sessionId}:collapsed`;
      localStorage.setItem(key, String(next));
      return next;
    });
  }, [sessionId]);

  return (
    <div className="qt-terminal-embed">
      {/* Header */}
      <div className="qt-terminal-embed-header">
        <div className="flex items-center gap-2 flex-1">
          <button
            onClick={toggleCollapse}
            className="qt-button-icon p-1"
            aria-label={collapsed ? 'Expand' : 'Collapse'}
          >
            <Icon
              name="arrow-down"
              className={`w-4 h-4 transition-transform ${collapsed ? '-rotate-90' : ''}`}
            />
          </button>
          <h3 className="text-sm font-medium">{title}</h3>
        </div>

        <TerminalEmbedActions exited={session.state === 'exited'} onPopOut={handlePopOut} onKill={handleKill} />
      </div>

      {/* Terminal Body */}
      {!collapsed && (
        isInTerminalPane ? (
          <div className="qt-terminal-embed-footer">
            <span className="qt-text-secondary">
              Showing in Terminal Mode pane.
            </span>
            <button
              type="button"
              onClick={handleFocusPane}
              className="qt-button-secondary text-xs px-2 py-1"
              title="Focus the Terminal Mode pane"
            >
              Go to pane →
            </button>
          </div>
        ) : (
          <div className="qt-terminal-surface" style={{ height: '360px' }}>
            <Terminal
              sessionId={sessionId}
              className="h-full w-full"
            />
          </div>
        )
      )}
    </div>
  );
}
