import { describe, expect, it } from 'vitest'
import { stepZoomFactor } from '../zoom-utils.js'

describe('zoom-utils', () => {
  it('steps zoom factors cleanly up, down, and back to 1.0 across standard Chrome presets', () => {
    expect(stepZoomFactor(1.0, 'in')).toBe(1.1)
    expect(stepZoomFactor(1.1, 'in')).toBe(1.25)
    expect(stepZoomFactor(3.0, 'in')).toBe(3.0)

    expect(stepZoomFactor(1.0, 'out')).toBe(0.9)
    expect(stepZoomFactor(0.9, 'out')).toBe(0.8)
    expect(stepZoomFactor(0.25, 'out')).toBe(0.25)

    expect(stepZoomFactor(1.75, 'reset')).toBe(1.0)
    expect(stepZoomFactor(Number.NaN, 'in')).toBe(1.1)
  })
})
