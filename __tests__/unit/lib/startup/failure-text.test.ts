import { startupFailureText } from '@/lib/startup/failure-text'

it('keeps the reason and the step, names no place on disk, and points to the log', () => {
  const text = startupFailureText(new Error("EACCES: permission denied, mkdir '/srv/quill/data'"), 'ensure-data-directories')
  expect(text).toBe(
    'permission denied (EACCES). Start-up stopped at the step "ensure-data-directories". The server\'s log has the full account.',
  )
})

it('does not point to the log twice', () => {
  expect(startupFailureText(new Error('It broke. See the logs.'), 'run-migrations')).toBe(
    'It broke. See the logs. Start-up stopped at the step "run-migrations".',
  )
})
