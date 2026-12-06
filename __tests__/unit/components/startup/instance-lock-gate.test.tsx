/**
 * The lock-conflict screen ("Database In Use").
 *
 * It used to render every conflict as a live holder, so an unreadable lock
 * file showed "PID: 0", "Host: unknown (lock file could not be read)" and
 * "Since:" set to the moment of failure, while the actual reason — a
 * permissions error, say — appeared nowhere (#410).
 *
 * Guards: components/startup/instance-lock-gate.tsx
 */

import React from 'react'
import { render, screen } from '@testing-library/react'
import { InstanceLockGate } from '@/components/startup/instance-lock-gate'
import type { InstanceLockConflict } from '@/lib/startup/startup-state'

const mockHealth: { lockConflict: InstanceLockConflict | null } = { lockConflict: null }
jest.mock('@/hooks/useHealthCheck', () => ({
  useHealthCheck: () => ({ lockConflict: mockHealth.lockConflict, versionBlock: null }),
}))

const UNREADABLE_MESSAGE =
  'The instance lock file at /data/quilltap.lock could not be read (EACCES: permission denied, open ' +
  "'/data/quilltap.lock'), so Quilltap cannot tell whether another instance is using this database and will not open it."

function conflict(overrides: Partial<InstanceLockConflict>): InstanceLockConflict {
  return {
    kind: 'held',
    message: 'Another Quilltap instance (Docker container, PID 27 on 2656f2de3f8a) is already using this database.',
    pid: 27,
    hostname: '2656f2de3f8a',
    environment: 'docker',
    startedAt: '2026-06-01T09:00:00.000Z',
    lockPath: '/data/quilltap.lock',
    ...overrides,
  }
}

describe('InstanceLockGate', () => {
  afterEach(() => {
    mockHealth.lockConflict = null
  })

  it('renders nothing without a conflict', () => {
    const { container } = render(<InstanceLockGate />)

    expect(container).toBeEmptyDOMElement()
  })

  it('names the holder of a held lock', () => {
    mockHealth.lockConflict = conflict({})

    render(<InstanceLockGate />)

    expect(screen.getByRole('heading', { name: 'Database In Use' })).toBeInTheDocument()
    expect(screen.getByText('a Docker container')).toBeInTheDocument()
    expect(screen.getByText('27')).toBeInTheDocument()
    expect(screen.getByText('2656f2de3f8a')).toBeInTheDocument()
    expect(screen.getByText('npx quilltap db --lock-status')).toBeInTheDocument()
    expect(screen.getByText('npx quilltap db --lock-override')).toBeInTheDocument()
  })

  it('shows the reason, and no placeholder holder, when the lock file could not be read', () => {
    mockHealth.lockConflict = conflict({
      kind: 'unreadable',
      message: UNREADABLE_MESSAGE,
      pid: 0,
      hostname: 'unknown (lock file could not be read)',
      environment: 'local',
      startedAt: new Date().toISOString(),
    })

    render(<InstanceLockGate />)

    expect(screen.getByRole('heading', { name: 'A Lock That Will Not Be Read' })).toBeInTheDocument()
    expect(screen.getByText(UNREADABLE_MESSAGE)).toBeInTheDocument()
    expect(screen.queryByText('Database In Use')).not.toBeInTheDocument()
    expect(screen.queryByText('PID:')).not.toBeInTheDocument()
    expect(screen.queryByText('Host:')).not.toBeInTheDocument()
    expect(screen.queryByText('Since:')).not.toBeInTheDocument()
    expect(screen.queryByText(/unknown \(lock file could not be read\)/)).not.toBeInTheDocument()
    // `--lock-clean` refuses a file it cannot read; the screen must not offer it.
    expect(screen.queryByText(/--lock-clean/)).not.toBeInTheDocument()
  })

  it('shows the reason when the lock file is still being written', () => {
    const message = 'The instance lock file at /data/quilltap.lock is incomplete and was written moments ago.'
    mockHealth.lockConflict = conflict({ kind: 'incomplete', message, pid: 0 })

    render(<InstanceLockGate />)

    expect(screen.getByRole('heading', { name: 'A Lock Still Being Written' })).toBeInTheDocument()
    expect(screen.getByText(message)).toBeInTheDocument()
    expect(screen.queryByText('PID:')).not.toBeInTheDocument()
  })
})
