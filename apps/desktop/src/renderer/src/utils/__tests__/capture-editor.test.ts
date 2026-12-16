import { describe, expect, it } from 'vitest'
import {
  clampCropRect,
  computeArrowHead,
  createEditorHistory,
  mapClientPointToImage,
  normalizeRect,
  pushEditorHistory,
  redoEditorHistory,
  shouldUseScrollableFitWidth,
  undoEditorHistory,
  type CaptureEditorSnapshot,
} from '../capture-editor.js'

function makeSnapshot(tag: string): CaptureEditorSnapshot {
  return {
    imageDataUrl: `data:image/png;base64,${tag}`,
    width: 1200,
    height: 800,
    annotations: [],
  }
}

describe('capture-editor pure helpers', () => {
  it('normalizes drag rectangles across all directions', () => {
    expect(normalizeRect({ x: 100, y: 80 }, { x: 20, y: 10 })).toEqual({
      x: 20,
      y: 10,
      w: 80,
      h: 70,
    })
    expect(normalizeRect({ x: 10, y: 15 }, { x: 45, y: 55 })).toEqual({
      x: 10,
      y: 15,
      w: 35,
      h: 40,
    })
  })

  it('clamps crop rectangles and rejects sub-minimum selections', () => {
    expect(clampCropRect({ x: -12, y: 10.4, w: 500, h: 900 }, 400, 300)).toEqual({
      x: 0,
      y: 10,
      w: 400,
      h: 290,
    })
    expect(clampCropRect({ x: 10, y: 10, w: 3, h: 40 }, 400, 300)).toBeNull()
    expect(clampCropRect({ x: 410, y: 10, w: 50, h: 50 }, 400, 300)).toBeNull()
  })

  it('maps DOM client coordinates onto clamped natural image coordinates', () => {
    const pt = mapClientPointToImage(
      350,
      200,
      { left: 100, top: 50, width: 500, height: 250 },
      1000,
      500,
    )
    expect(pt).toEqual({ x: 500, y: 300 })

    const clamped = mapClientPointToImage(
      20,
      900,
      { left: 100, top: 50, width: 500, height: 250 },
      1000,
      500,
    )
    expect(clamped).toEqual({ x: 0, y: 500 })
  })

  it('computes symmetric arrowhead wing endpoints', () => {
    const [left, right] = computeArrowHead({ x: 0, y: 0 }, { x: 100, y: 0 }, 20)
    expect(left.x).toBeCloseTo(100 - 20 * Math.cos(Math.PI / 6), 5)
    expect(right.x).toBeCloseTo(left.x, 5)
    expect(left.y).toBeCloseTo(-right.y, 5)
    expect(Math.abs(left.y)).toBeCloseTo(10, 5)
  })

  it('enables scrollable fit-width layout only for tall screenshots', () => {
    expect(shouldUseScrollableFitWidth(1280, 720)).toBe(false)
    expect(shouldUseScrollableFitWidth(1280, 3200)).toBe(true)
    expect(shouldUseScrollableFitWidth(0, 100)).toBe(false)
  })

  it('tracks undo/redo history stacks, branches, and capacity limits', () => {
    let h = createEditorHistory(makeSnapshot('0'))
    h = pushEditorHistory(h, makeSnapshot('1'), 3)
    h = pushEditorHistory(h, makeSnapshot('2'), 3)
    h = pushEditorHistory(h, makeSnapshot('3'), 3)
    h = pushEditorHistory(h, makeSnapshot('4'), 3)

    expect(h.present.imageDataUrl).toContain('4')
    expect(h.past.map((s) => s.imageDataUrl.slice(-1))).toEqual(['1', '2', '3'])

    h = undoEditorHistory(h)
    expect(h.present.imageDataUrl).toContain('3')
    expect(h.future.map((s) => s.imageDataUrl.slice(-1))).toEqual(['4'])

    // Pushing after undo discards redo future branch
    h = pushEditorHistory(h, makeSnapshot('5'), 3)
    expect(h.future).toEqual([])
    expect(h.present.imageDataUrl).toContain('5')

    h = undoEditorHistory(h)
    expect(h.present.imageDataUrl).toContain('3')
    h = redoEditorHistory(h)
    expect(h.present.imageDataUrl).toContain('5')
  })
})
