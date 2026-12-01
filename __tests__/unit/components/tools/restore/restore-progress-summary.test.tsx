/**
 * Regression for #373: the restore summary showed the restored connection
 * profile count under the label "API Keys". It is labeled "Connection
 * Profiles".
 */
import React from 'react'
import { render, screen } from '@testing-library/react'
import { RestoreProgress } from '@/components/tools/restore/RestoreProgress'

jest.mock('@/components/ui/Spinner', () => ({ Spinner: () => null }))

const summary = {
  characters: 1,
  chats: 2,
  messages: 3,
  tags: 0,
  files: 4,
  memories: 0,
  profiles: { connection: 7, image: 0, embedding: 0 },
  templates: {},
  warnings: [],
} as never

describe('RestoreProgress summary (#373)', () => {
  it('labels the connection profile count "Connection Profiles"', () => {
    render(<RestoreProgress restoring={false} restoreSummary={summary} error={null} />)
    const label = screen.getByText('Connection Profiles')
    expect(label.previousElementSibling).toHaveTextContent('7')
    expect(screen.queryByText('API Keys')).toBeNull()
  })
})
