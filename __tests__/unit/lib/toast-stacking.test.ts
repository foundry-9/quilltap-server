/**
 * @jest-environment jsdom
 *
 * Regression: toasts raised from inside a dialog were hidden behind it.
 *
 * The toast container sat at z-index 50, below every dialog overlay
 * (z-[60] … z-[101]), so an error toast from a save inside a modal appeared
 * behind the modal. The container must stack above every dialog layer the app
 * declares, and below the full-screen startup gates at z-[9999].
 */

import { readSourceFiles } from '../../helpers/source-tree'
import { showErrorToast } from '@/lib/toast'

const STARTUP_GATE_Z = 9999

function collectZIndices(roots: string[]): number[] {
  const found: number[] = []
  const files = readSourceFiles({
    roots,
    extensions: ['.ts', '.tsx', '.css'],
    exclude: [/\.stories\./],
  })
  for (const { text } of files) {
    for (const m of text.matchAll(/\bz-\[(\d+)\]/g)) found.push(Number(m[1]))
    for (const m of text.matchAll(/z-index:\s*(\d+)/g)) found.push(Number(m[1]))
  }
  return found
}

describe('toast stacking order', () => {
  it('puts the toast container above every dialog layer and below the startup gates', () => {
    showErrorToast('Saving failed', 60_000)

    const container = document.querySelector<HTMLDivElement>('[data-toast-container]')
    expect(container).not.toBeNull()
    const toastZ = Number(container!.style.zIndex)

    const dialogLayers = collectZIndices(['components', 'app', 'server']).filter((z) => z < STARTUP_GATE_Z)

    expect(dialogLayers.length).toBeGreaterThan(0)
    expect(toastZ).toBeGreaterThan(Math.max(...dialogLayers))
    expect(toastZ).toBeLessThan(STARTUP_GATE_Z)
  })
})
