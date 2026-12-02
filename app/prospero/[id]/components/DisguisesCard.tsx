'use client'

/**
 * Disguises Card
 *
 * Per-project Disguises card on the Prospero project page: the shared
 * Disguises browser on this project's store — the false faces any character
 * in this project's chats may be given to wear. The same editor, folders,
 * portraits and transfers the Disguises dialog offers when it browses a
 * project.
 *
 * @module app/prospero/[id]/components/DisguisesCard
 */

import { useMemo } from 'react'
import { CollapsibleCard } from '@/components/ui/CollapsibleCard'
import { Icon } from '@/components/ui/icon'
import { useDisguiseList } from '@/lib/hooks/use-disguises'
import type { DisguiseContainer } from '@/lib/disguises/container'
import { DisguisesPanel } from '@/components/disguises/disguises-control-dialog'

interface DisguisesCardProps {
  projectId: string
  expanded: boolean
  onToggle: () => void
}

export function DisguisesCard({ projectId, expanded, onToggle }: DisguisesCardProps) {
  const container = useMemo<DisguiseContainer>(() => ({ scope: 'project', id: projectId }), [projectId])
  const { disguises } = useDisguiseList(container, { includeArchived: false })

  return (
    <CollapsibleCard
      icon={<Icon name="mask" className="w-5 h-5 qt-text-primary" />}
      title={`Disguises (${disguises.length})`}
      description="False faces any character in this project’s chats may be given to wear"
      isOpen={expanded}
      onOpenChange={() => onToggle()}
    >
      <DisguisesPanel container={container} />
    </CollapsibleCard>
  )
}
