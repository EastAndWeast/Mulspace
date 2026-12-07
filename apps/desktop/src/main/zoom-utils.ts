import type { TabZoomMode } from '@wb/contracts'

export const STANDARD_ZOOM_FACTORS = [
  0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0,
] as const

export function stepZoomFactor(currentFactor: number, mode: TabZoomMode): number {
  if (mode === 'reset') return 1.0
  const cur = Number.isFinite(currentFactor) && currentFactor > 0 ? currentFactor : 1.0
  if (mode === 'in') {
    for (const step of STANDARD_ZOOM_FACTORS) {
      if (step > cur + 0.01) return step
    }
    return STANDARD_ZOOM_FACTORS[STANDARD_ZOOM_FACTORS.length - 1] ?? 3.0
  }
  for (let i = STANDARD_ZOOM_FACTORS.length - 1; i >= 0; i--) {
    if (STANDARD_ZOOM_FACTORS[i]! < cur - 0.01) return STANDARD_ZOOM_FACTORS[i]!
  }
  return STANDARD_ZOOM_FACTORS[0] ?? 0.25
}
