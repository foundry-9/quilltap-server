'use client'

/**
 * The Salon's message-column avatar for a disguise with no portrait yet: the
 * mask at chat-avatar size with the name beneath, never the wearer's face.
 * Shared by a desktop message row and the streaming message.
 *
 * @module app/salon/[id]/components/DisguisePlaceholderAvatar
 */

import { DisguisePortrait } from '@/components/disguises/disguise-preview'

export function DisguisePlaceholderAvatar({ name, testId }: Readonly<{ name: string; testId: string }>) {
  return (
    <div className="flex flex-col items-center w-32 gap-1">
      <DisguisePortrait url={null} size={120} height={150} name={name} testId={testId} />
      <span className="text-sm font-medium text-center break-words">{name}</span>
    </div>
  )
}
