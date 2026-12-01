'use client'

/**
 * The log of the tool loops under way in a scope that have no stream of their
 * own: a Carina answerer, Brahma consulted inline, a custom tool's researched
 * consult. One `AgentRunProgress` per run — who is at work, a line per tool
 * call, the reasoning as it arrives — exactly as the Scenario Builder and the
 * Atlas wizard show theirs. Renders nothing while nothing is running.
 *
 * Shown wherever such a run can be started from: the Salon (above the
 * composer), the custom-tool run and intervention dialogs, the Run Tool
 * dialog, and Pascal's Workbench.
 *
 * @module components/agent-stream/AgentRunLog
 */

import { useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useAgentRuns } from '@/lib/hooks/use-agent-runs'
import { agentRunLabel, agentRunListLabel, describeAgentRunActivity } from '@/lib/agent-runs/describe'

// Loaded when the first run appears: the progress view brings the Markdown
// renderer with it (for the thinking block), and most of the surfaces that
// mount this log never show a run.
const AgentRunProgress = dynamic(() => import('./AgentRunProgress').then((m) => m.AgentRunProgress), {
  ssr: false,
})

/** How near the bottom counts as "following the log". */
const FOLLOW_SLACK_PX = 48

export interface AgentRunLogProps {
  /** A chat id, or `WORKBENCH_AGENT_RUN_SCOPE`. Null reads nothing. */
  scope: string | null
  /** Read only while true — a dialog passes "my request is in flight". */
  enabled?: boolean
  /**
   * `strip` is a bordered band across the Salon, above the composer; `header`
   * sits above a dialog's content, with room beneath it; `inline` flows with
   * whatever spaces the content around it. In each the log scrolls within
   * itself once it is tall, following its newest line.
   */
  variant?: 'strip' | 'header' | 'inline'
}

const VARIANT_CLASS: Record<NonNullable<AgentRunLogProps['variant']>, string> = {
  strip: 'qt-agent-run-log qt-agent-run-log-strip',
  header: 'qt-agent-run-log qt-agent-run-log-header',
  inline: 'qt-agent-run-log',
}

export function AgentRunLog({ scope, enabled = true, variant = 'inline' }: AgentRunLogProps) {
  const runs = useAgentRuns(scope, enabled)
  const boxRef = useRef<HTMLElement>(null)
  // Follow the newest line unless the reader has scrolled up to read.
  const followingRef = useRef(true)
  const showing = runs.length > 0

  // A log that has just appeared may be out of sight — above the fold of a
  // dialog scrolled down to its Run button. Bring it into view, once.
  useEffect(() => {
    if (!showing) return
    followingRef.current = true
    boxRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [showing])

  useEffect(() => {
    const box = boxRef.current
    if (box && followingRef.current) box.scrollTop = box.scrollHeight
  }, [runs])

  if (!showing) return null

  return (
    <section
      ref={boxRef}
      aria-label="Enquiries under way"
      data-testid="agent-run-log"
      // A region that scrolls must be reachable without a mouse.
      tabIndex={0}
      className={VARIANT_CLASS[variant]}
      onScroll={(event) => {
        const box = event.currentTarget
        followingRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_SLACK_PX
      }}
    >
      {runs.map((run) => (
        <AgentRunProgress
          key={run.id}
          label={agentRunLabel(run)}
          listLabel={agentRunListLabel(run)}
          toolCalls={run.toolCalls}
          reasoning={run.reasoning}
          describe={describeAgentRunActivity}
        />
      ))}
    </section>
  )
}
