/** Prism is told, before it loads, to leave the page's own code blocks alone. */

const scope = globalThis as unknown as { Prism?: Record<string, unknown> }

afterEach(() => {
  delete scope.Prism
  jest.resetModules()
})

it('sets both flags before Prism is there', () => {
  delete scope.Prism
  jest.isolateModules(() => void require('@/lib/editor/code-prism-manual'))
  expect(scope.Prism).toEqual({ manual: true, disableWorkerMessageHandler: true })
})

it('keeps a Prism that is there, and turns its automatic run off', () => {
  const languages = {}
  scope.Prism = { languages, manual: false }
  jest.isolateModules(() => void require('@/lib/editor/code-prism-manual'))
  expect(scope.Prism).toEqual({ languages, manual: true })
})
