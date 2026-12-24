/** The strength slider's bounds for a LoRA: the plugin's own, or 0 to 2 in steps of 0.05, starting at 1. */

import type { ImageLoraSupport } from '@quilltap/plugin-sdk'
import { DEFAULT_LORA_SCALE, resolveLoraScaleBounds } from '@/lib/image-gen/lora-scale'

const support = (scale?: ImageLoraSupport['scale']) => ({ scale }) as ImageLoraSupport

it('falls back to 0 to 2 when the plugin declares no scale, with a copy of its own', () => {
  const bounds = resolveLoraScaleBounds(support())
  expect(bounds).toEqual({ min: 0, max: 2, default: 1, step: 0.05 })
  expect(bounds).not.toBe(DEFAULT_LORA_SCALE)
})

it('takes what the plugin declares, and the usual step when it names none', () => {
  expect(resolveLoraScaleBounds(support({ min: -1, max: 4, default: 0.8, step: 0.1 }))).toEqual({ min: -1, max: 4, default: 0.8, step: 0.1 })
  expect(resolveLoraScaleBounds(support({ min: -1, max: 4, default: 0.8 }))).toEqual({ min: -1, max: 4, default: 0.8, step: 0.05 })
})
