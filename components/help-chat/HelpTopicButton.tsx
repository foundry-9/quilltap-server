'use client'

/**
 * HelpTopicButton
 *
 * The small help icon beside a page heading or a settings card's toggle. A
 * click opens the Help dialog's Guide on one help page, through
 * `openHelpTopic` (the one way to open a given help page from the app).
 * Outside the help provider (a test, a page with no help) it draws nothing.
 *
 * It is a plain click target: no shortcut, and nothing global, so a copy in a
 * hidden workspace tab stays quiet.
 *
 * @module components/help-chat/HelpTopicButton
 */

import { useHelpChatOptional } from '@/components/providers/help-chat-provider'
import { Icon } from '@/components/ui/icon'

export interface HelpTopicButtonProps {
  /** Help page to open: a file name in `help/` without `.md`. */
  slug: string
  /** What the help is about, for the accessible name "Help: <topic>". */
  topic: string
}

export function HelpTopicButton({ slug, topic }: HelpTopicButtonProps) {
  const help = useHelpChatOptional()
  if (!help) return null
  const name = `Help: ${topic}`
  return (
    <button
      type="button"
      className="qt-button-icon qt-button-ghost flex-shrink-0"
      aria-label={name}
      title={name}
      onClick={() => help.openHelpTopic(slug)}
    >
      <Icon name="help" className="w-4 h-4" />
    </button>
  )
}
