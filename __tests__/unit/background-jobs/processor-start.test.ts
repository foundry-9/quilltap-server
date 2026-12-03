/**
 * @jest-environment node
 *
 * `startProcessor` (the Tasks Queue's Start Queue) is `ensureProcessorRunning`
 * through a static import.
 *
 * It used to load the host module with `require` at call time. In the server
 * bundle that module is asynchronous, so `require` handed back a promise and
 * every Start Queue answered 500 with "ensureProcessorRunning is not a
 * function" — which nothing noticed while a stopped queue restarted itself
 * five seconds later.
 */

import fs from 'fs'
import path from 'path'
import { startProcessor } from '@/lib/background-jobs/processor'
import { ensureProcessorRunning } from '@/lib/background-jobs/host/processor-host'

jest.mock('@/lib/background-jobs/host/processor-host', () => ({
  ensureProcessorRunning: jest.fn(),
  stopProcessor: jest.fn(),
  isProcessorRunning: jest.fn(),
  getProcessorStatus: jest.fn(),
  wakeProcessor: jest.fn(),
  notifyChild: jest.fn(),
}))

jest.mock('@/lib/background-jobs/host/job-dispatcher', () => ({
  resetStuckJobs: jest.fn(),
}))

describe('startProcessor', () => {
  it('starts the processor through the host', () => {
    startProcessor()
    expect(ensureProcessorRunning).toHaveBeenCalledTimes(1)
  })

  it('reaches the host by a static import, never a call-time require', () => {
    const source = fs.readFileSync(path.join(process.cwd(), 'lib/background-jobs/processor.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code).not.toMatch(/\brequire\s*\(/)
  })
})
