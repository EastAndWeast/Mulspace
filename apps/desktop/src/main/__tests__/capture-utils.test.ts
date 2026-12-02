import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildCaptureFilename,
  computeFullPageCaptureClip,
  HIGH_DPI_MAX_HEIGHT,
  MAX_FULL_PAGE_HEIGHT,
  MAX_FULL_PAGE_WIDTH,
  resolveCaptureSaveDir,
  resolveUniqueCapturePath,
  sanitizeCaptureFilename,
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
})
