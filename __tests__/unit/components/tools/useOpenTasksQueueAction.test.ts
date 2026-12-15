/**
 * @jest-environment jsdom
 *
 * A "queued" toast's **Open Tasks Queue** opens the queue filtered to the kind
 * of the job it queued (S13.P9): story backgrounds and avatars are Images,
 * conversation rendering is whatever `JOB_TYPE_ACTIVITY` says (Summaries). A
 * job type no chip counts opens the queue unfiltered.
 */
import { renderHook } from '@testing-library/react'
import { useOpenTasksQueueAction, OPEN_TASKS_QUEUE_LABEL } from '@/components/tools/tasks-queue/hooks/useOpenTasksQueueAction'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import type { BackgroundJobType } from '@/lib/schemas/job.types'

jest.mock('@/components/workspace/useWorkspaceNavigate', () => ({ useWorkspaceNavigate: jest.fn() }))

let mockNavigate: jest.Mock

beforeEach(() => {
  mockNavigate = jest.fn()
  jest.mocked(useWorkspaceNavigate).mockReturnValue(mockNavigate)
})

describe('useOpenTasksQueueAction', () => {
  it.each<[BackgroundJobType, string]>([
    ['STORY_BACKGROUND_GENERATION', '/settings?section=tasks-queue&kind=image'],
    ['CHARACTER_AVATAR_GENERATION', '/settings?section=tasks-queue&kind=image'],
    ['CONVERSATION_RENDER', '/settings?section=tasks-queue&kind=summary'],
    ['AUTONOMOUS_ROOM_TURN', '/settings?section=tasks-queue'],
  ])('a %s toast opens %s', (jobType, href) => {
    const { result } = renderHook(() => useOpenTasksQueueAction(jobType))
    expect(result.current.label).toBe(OPEN_TASKS_QUEUE_LABEL)
    result.current.onClick()
    expect(mockNavigate).toHaveBeenCalledWith(href)
  })
})
