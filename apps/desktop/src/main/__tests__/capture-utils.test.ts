import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCaptureFilename,
  buildPrepareLongCaptureScript,
  computeFullPageCaptureClip,
  computeStitchCrop,
  HIGH_DPI_MAX_HEIGHT,
  MAX_FULL_PAGE_HEIGHT,
  MAX_FULL_PAGE_WIDTH,
  resolveCaptureSaveDir,
  resolveUniqueCapturePath,
  sanitizeCaptureFilename,
  stitchBitmapSlices,
} from '../capture-utils.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('capture-utils', () => {
  it('computes bounded full-page CDP clip with adaptive scale for tall pages', () => {
    expect(computeFullPageCaptureClip(1440, 2400, 2)).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: 2400,
      scale: 2,
    })

    // Very tall page drops scale to 1 to keep memory bounded
    expect(computeFullPageCaptureClip(1440, HIGH_DPI_MAX_HEIGHT + 500, 2)).toEqual({
      x: 0,
      y: 0,
      width: 1440,
      height: HIGH_DPI_MAX_HEIGHT + 500,
      scale: 1,
    })

    // Clamps extreme and degenerate sizes
    expect(computeFullPageCaptureClip(99_999, 99_999, 3)).toEqual({
      x: 0,
      y: 0,
      width: MAX_FULL_PAGE_WIDTH,
      height: MAX_FULL_PAGE_HEIGHT,
      scale: 1,
    })
    expect(computeFullPageCaptureClip(0, Number.NaN, -1)).toEqual({
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      scale: 1,
    })
  })

  it('builds and sanitizes capture filenames without allowing path traversal', () => {
    const fixedDate = new Date(2026, 11, 2, 14, 5, 9)
    expect(buildCaptureFilename('long', 'png', fixedDate)).toBe('mulspace-long-20261202-140509.png')
    expect(buildCaptureFilename('rec', 'webm', fixedDate)).toBe('mulspace-rec-20261202-140509.webm')

    expect(sanitizeCaptureFilename('../../../etc/passwd', 'fallback.png', 'png')).toBe('passwd.png')
    expect(sanitizeCaptureFilename('sub\\my:shot?.png', 'fallback.png', 'png')).toBe('my-shot-.png')
    expect(sanitizeCaptureFilename('', 'fallback.png', 'png')).toBe('fallback.png')
    expect(sanitizeCaptureFilename('demo', 'fallback.webm', 'webm')).toBe('demo.webm')
  })

  it('resolves configured save dir and creates unique file paths without overwriting', async () => {
    expect(resolveCaptureSaveDir('  /custom/shots  ', '/downloads')).toBe('/custom/shots')
    expect(resolveCaptureSaveDir('   ', '/downloads')).toBe('/downloads')

    const dir = await mkdtemp(join(tmpdir(), 'wb-capture-test-'))
    tempDirs.push(dir)
    const nested = join(dir, 'nested')

    const p1 = await resolveUniqueCapturePath(nested, 'shot.png')
    expect(p1).toBe(join(nested, 'shot.png'))
    await writeFile(p1, '1')

    const p2 = await resolveUniqueCapturePath(nested, 'shot.png')
    expect(p2).toBe(join(nested, 'shot-2.png'))
    await writeFile(p2, '2')

    const p3 = await resolveUniqueCapturePath(nested, 'shot.png')
    expect(p3).toBe(join(nested, 'shot-3.png'))
  })

  it('computes overlap-free crop regions for window and inner-container scroll frames', () => {
    // 2x Retina display: 600px CSS viewport => 1200px bitmap height
    const f0 = computeStitchCrop({
      frameHeightPx: 1200,
      viewportHeightCss: 600,
      actualScrollCss: 0,
      coveredBottomCss: 0,
      isFirstFrame: true,
    })
    expect(f0).toEqual({ cropTopPx: 0, cropHeightPx: 1200, nextCoveredBottomCss: 600 })

    const f1 = computeStitchCrop({
      frameHeightPx: 1200,
      viewportHeightCss: 600,
      actualScrollCss: 600,
      coveredBottomCss: f0.nextCoveredBottomCss,
      isFirstFrame: false,
    })
    expect(f1).toEqual({ cropTopPx: 0, cropHeightPx: 1200, nextCoveredBottomCss: 1200 })

    // Partial final scroll: requested 1200, browser clamped at 950 -> 250 CSS px overlap (500px bitmap overlap)
    const f2 = computeStitchCrop({
      frameHeightPx: 1200,
      viewportHeightCss: 600,
      actualScrollCss: 950,
      coveredBottomCss: f1.nextCoveredBottomCss,
      isFirstFrame: false,
    })
    expect(f2).toEqual({ cropTopPx: 500, cropHeightPx: 700, nextCoveredBottomCss: 1550 })

    // Inner SPA container: top=50, height=400 in 600 CSS viewport (1x DPR)
    const c0 = computeStitchCrop({
      frameHeightPx: 600,
      viewportHeightCss: 600,
      actualScrollCss: 0,
      coveredBottomCss: 0,
      isFirstFrame: true,
      containerTopCss: 50,
      containerHeightCss: 400,
    })
    expect(c0).toEqual({ cropTopPx: 0, cropHeightPx: 450, nextCoveredBottomCss: 400 })

    const c1 = computeStitchCrop({
      frameHeightPx: 600,
      viewportHeightCss: 600,
      actualScrollCss: 300, // overlapped 100 CSS px of container
      coveredBottomCss: c0.nextCoveredBottomCss,
      isFirstFrame: false,
      containerTopCss: 50,
      containerHeightCss: 400,
    })
    expect(c1).toEqual({ cropTopPx: 150, cropHeightPx: 300, nextCoveredBottomCss: 700 })

    // Inner container extending past viewport bottom: only 500 CSS px visible in 600px viewport
    const clipped0 = computeStitchCrop({
      frameHeightPx: 600,
      viewportHeightCss: 600,
      actualScrollCss: 0,
      coveredBottomCss: 0,
      isFirstFrame: true,
      containerTopCss: 100,
      containerHeightCss: 800,
    })
    expect(clipped0).toEqual({ cropTopPx: 0, cropHeightPx: 600, nextCoveredBottomCss: 500 })

    const clipped1 = computeStitchCrop({
      frameHeightPx: 600,
      viewportHeightCss: 600,
      actualScrollCss: 500,
      coveredBottomCss: clipped0.nextCoveredBottomCss,
      isFirstFrame: false,
      containerTopCss: 100,
      containerHeightCss: 800,
    })
    expect(clipped1).toEqual({ cropTopPx: 100, cropHeightPx: 500, nextCoveredBottomCss: 1000 })
  })

  it('stitches BGRA bitmap slices cleanly with overlap trimming and guards mismatched widths', () => {
    const makeStripeBitmap = (width: number, height: number, fillByte: number): Buffer => {
      const buf = Buffer.alloc(width * height * 4)
      for (let r = 0; r < height; r++) {
        buf.fill((fillByte + r) & 0xff, r * width * 4, (r + 1) * width * 4)
      }
      return buf
    }

    const b1 = makeStripeBitmap(4, 3, 10) // rows carry 10, 11, 12
    const b2 = makeStripeBitmap(4, 3, 20) // rows carry 20, 21, 22; crop top 1 -> 21, 22
    const badWidth = makeStripeBitmap(5, 2, 99)

    const stitched = stitchBitmapSlices([
      { width: 4, height: 3, bitmap: b1, cropTopPx: 0, cropHeightPx: 3 },
      { width: 5, height: 2, bitmap: badWidth, cropTopPx: 0, cropHeightPx: 2 },
      { width: 4, height: 3, bitmap: b2, cropTopPx: 1, cropHeightPx: 2 },
    ])

    expect(stitched.width).toBe(4)
    expect(stitched.height).toBe(5)
    expect(stitched.bitmap.byteLength).toBe(4 * 5 * 4)
    expect(stitched.bitmap[0]).toBe(10)
    expect(stitched.bitmap[2 * 4 * 4]).toBe(12)
    expect(stitched.bitmap[3 * 4 * 4]).toBe(21)
    expect(stitched.bitmap[4 * 4 * 4]).toBe(22)
  })

  it('allows body as a scroll container fallback when bodyScrollsWindow is true', () => {
    const script = buildPrepareLongCaptureScript()
    expect(script).toContain('(el === body && !bodyScrollsWindow)')
  })
})
