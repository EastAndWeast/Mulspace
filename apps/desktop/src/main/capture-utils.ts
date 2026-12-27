import { access, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

export const MAX_FULL_PAGE_WIDTH = 4096
export const MAX_FULL_PAGE_HEIGHT = 16_384
export const HIGH_DPI_MAX_HEIGHT = 5000
export const MAX_FULL_PAGE_CSS_HEIGHT = 18_000
export const MAX_FULL_PAGE_FRAMES = 24

export interface StitchCropInput {
  frameHeightPx: number
  viewportHeightCss: number
  actualScrollCss: number
  coveredBottomCss: number
  isFirstFrame: boolean
  containerTopCss?: number
  containerHeightCss?: number
}

export interface StitchCropResult {
  cropTopPx: number
  cropHeightPx: number
  nextCoveredBottomCss: number
}

export function computeStitchCrop(input: StitchCropInput): StitchCropResult {
  const frameH = Math.max(0, Math.round(input.frameHeightPx))
  const vpH = Math.max(1, input.viewportHeightCss)
  const scaleY = frameH / vpH

  if (input.containerTopCss !== undefined && input.containerHeightCss !== undefined) {
    const cTop = Math.max(0, input.containerTopCss)
    const cHeight = Math.max(1, input.containerHeightCss)
    const visibleContainerH = Math.max(1, Math.min(cHeight, vpH - cTop))
    const cBottomPx = Math.min(frameH, Math.round((cTop + visibleContainerH) * scaleY))

    if (input.isFirstFrame) {
      return {
        cropTopPx: 0,
        cropHeightPx: cBottomPx,
        nextCoveredBottomCss: input.actualScrollCss + visibleContainerH,
      }
    }

    const overlapCss = Math.max(0, input.coveredBottomCss - input.actualScrollCss)
    const cropTopPx = Math.min(cBottomPx, Math.round((cTop + overlapCss) * scaleY))
    return {
      cropTopPx,
      cropHeightPx: Math.max(0, cBottomPx - cropTopPx),
      nextCoveredBottomCss: Math.max(input.coveredBottomCss, input.actualScrollCss + visibleContainerH),
    }
  }

  if (input.isFirstFrame) {
    return {
      cropTopPx: 0,
      cropHeightPx: frameH,
      nextCoveredBottomCss: input.actualScrollCss + vpH,
    }
  }

  const overlapCss = Math.max(0, input.coveredBottomCss - input.actualScrollCss)
  const cropTopPx = Math.min(frameH, Math.round(overlapCss * scaleY))
  return {
    cropTopPx,
    cropHeightPx: Math.max(0, frameH - cropTopPx),
    nextCoveredBottomCss: Math.max(input.coveredBottomCss, input.actualScrollCss + vpH),
  }
}

export interface BitmapSlice {
  width: number
  height: number
  bitmap: Buffer
  cropTopPx: number
  cropHeightPx: number
}

export function stitchBitmapSlices(slices: BitmapSlice[]): {
  width: number
  height: number
  bitmap: Buffer
} {
  const firstValid = slices.find((s) => s.width > 0 && s.height > 0 && s.bitmap.byteLength > 0)
  if (!firstValid) {
    return { width: 0, height: 0, bitmap: Buffer.alloc(0) }
  }

  const baseWidth = firstValid.width
  const stride = baseWidth * 4
  const chunks: Buffer[] = []
  let totalRows = 0

  for (const slice of slices) {
    if (slice.width !== baseWidth || slice.height <= 0 || slice.cropHeightPx <= 0) continue
    const maxAvailRows = Math.min(slice.height, Math.floor(slice.bitmap.byteLength / stride))
    const startRow = Math.max(0, Math.min(maxAvailRows, Math.round(slice.cropTopPx)))
    const rowCount = Math.max(0, Math.min(maxAvailRows - startRow, Math.round(slice.cropHeightPx)))
    if (rowCount <= 0) continue

    const startOffset = startRow * stride
    const endOffset = (startRow + rowCount) * stride
    chunks.push(slice.bitmap.subarray(startOffset, endOffset))
    totalRows += rowCount
  }

  return {
    width: baseWidth,
    height: totalRows,
    bitmap: chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks),
  }
}

export const LONG_CAPTURE_WORLD_ID = 903

export function buildPrepareLongCaptureScript(): string {
  return `(async () => {
    const raf2 = () => new Promise((r) => {
      let done = false;
      const finish = () => { if (!done) { done = true; r(); } };
      setTimeout(finish, 80);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    });
    const doc = document.documentElement;
    const body = document.body;
    const vpW = window.innerWidth || (doc ? doc.clientWidth : 1);
    const vpH = window.innerHeight || (doc ? doc.clientHeight : 1);
    const docStyle = doc ? getComputedStyle(doc) : null;
    const bodyStyle = body ? getComputedStyle(body) : null;
    const winScrollH = Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0);
    const bodyScrollsWindow =
      Boolean(bodyStyle) &&
      (bodyStyle.overflowY === 'auto' || bodyStyle.overflowY === 'scroll' || bodyStyle.overflowY === 'overlay') &&
      Boolean(body && body.scrollHeight > vpH + 24);
    const winOverflowBlocked =
      (docStyle && docStyle.overflowY === 'hidden') &&
      (!bodyStyle || bodyStyle.overflowY === 'hidden' || bodyScrollsWindow);

    if (winScrollH > vpH + 24 && !winOverflowBlocked) {
      const origX = window.scrollX || 0;
      const origY = window.scrollY || 0;
      const origDocBehavior = doc ? doc.style.scrollBehavior : '';
      const origBodyBehavior = body ? body.style.scrollBehavior : '';
      if (doc) doc.style.scrollBehavior = 'auto';
      if (body) body.style.scrollBehavior = 'auto';
      window.scrollTo(origX, 0);
      await raf2();
      globalThis.__mulspaceLongCaptureState = {
        kind: 'window',
        origX,
        origY,
        origDocBehavior,
        origBodyBehavior,
        hidden: [],
      };
      return {
        kind: 'window',
        viewportWidth: vpW,
        viewportHeight: vpH,
        scrollHeight: Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0),
        containerTop: 0,
        containerHeight: vpH,
      };
    }

    let bestEl = null;
    let bestScore = 0;
    const all = document.querySelectorAll('*');
    const limit = Math.min(all.length, 4000);
    for (let i = 0; i < limit; i++) {
      const el = all[i];
      if (!el || el === doc || (el === body && !bodyScrollsWindow)) continue;
      if (el.scrollHeight <= el.clientHeight + 40 || el.clientHeight <= 0) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      if (st.overflowY !== 'auto' && st.overflowY !== 'scroll' && st.overflowY !== 'overlay') continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < vpW * 0.35 || rect.height < vpH * 0.35) continue;
      const score = el.scrollHeight * Math.max(1, rect.width);
      if (score > bestScore) {
        bestScore = score;
        bestEl = el;
      }
    }

    if (bestEl) {
      const origY = bestEl.scrollTop || 0;
      const origBehavior = bestEl.style.scrollBehavior;
      bestEl.style.scrollBehavior = 'auto';
      bestEl.scrollTop = 0;
      await raf2();
      const rect = bestEl.getBoundingClientRect();
      globalThis.__mulspaceLongCaptureState = {
        kind: 'container',
        container: bestEl,
        origY,
        origBehavior,
        hidden: [],
      };
      return {
        kind: 'container',
        viewportWidth: vpW,
        viewportHeight: vpH,
        scrollHeight: bestEl.scrollHeight,
        containerTop: Math.max(0, rect.top),
        containerHeight: Math.max(1, bestEl.clientHeight || rect.height),
      };
    }

    return {
      kind: 'none',
      viewportWidth: vpW,
      viewportHeight: vpH,
      scrollHeight: vpH,
      containerTop: 0,
      containerHeight: vpH,
    };
  })();`
}

export const HIDE_FIXED_OVERLAYS_SCRIPT = `(() => {
  const st = globalThis.__mulspaceLongCaptureState;
  if (!st || !Array.isArray(st.hidden)) return 0;
  const vpH = window.innerHeight || 1;
  const seen = new Set();
  const candidates = [];
  const all = document.querySelectorAll('*');
  const limit = Math.min(all.length, 4000);
  for (let i = 0; i < limit; i++) {
    const el = all[i];
    if (el && !seen.has(el)) { seen.add(el); candidates.push(el); }
  }
  const bodyChildren = document.body ? document.body.children : [];
  for (let i = 0; i < bodyChildren.length; i++) {
    const el = bodyChildren[i];
    if (el && !seen.has(el)) { seen.add(el); candidates.push(el); }
  }
  for (let i = 0; i < candidates.length; i++) {
    const el = candidates[i];
    if (!el || !(el instanceof HTMLElement)) continue;
    if (st.container && (el === st.container || el.contains(st.container))) continue;
    const cs = getComputedStyle(el);
    if (cs.position !== 'fixed' && cs.position !== 'sticky') continue;
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.height >= vpH * 0.55) continue;
    st.hidden.push({ el, prevVisibility: el.style.visibility });
    el.style.visibility = 'hidden';
  }
  return st.hidden.length;
})();`

export function buildScrollLongCaptureScript(targetY: number): string {
  const safeY = Math.max(0, Math.round(targetY))
  return `(async () => {
    const raf2 = () => new Promise((r) => {
      let done = false;
      const finish = () => { if (!done) { done = true; r(); } };
      setTimeout(finish, 80);
      requestAnimationFrame(() => requestAnimationFrame(finish));
    });
    const st = globalThis.__mulspaceLongCaptureState;
    if (!st) return null;
    const vpH = window.innerHeight || 1;
    if (st.kind === 'container' && st.container && st.container.isConnected) {
      st.container.scrollTop = ${safeY};
      await raf2();
      const rect = st.container.getBoundingClientRect();
      return {
        actualY: st.container.scrollTop || 0,
        scrollHeight: st.container.scrollHeight || vpH,
        viewportHeight: vpH,
        containerTop: Math.max(0, rect.top),
        containerHeight: Math.max(1, st.container.clientHeight || rect.height),
      };
    }
    window.scrollTo(st.origX || 0, ${safeY});
    await raf2();
    const doc = document.documentElement;
    const body = document.body;
    return {
      actualY: window.scrollY || 0,
      scrollHeight: Math.max(doc ? doc.scrollHeight : 0, body ? body.scrollHeight : 0, vpH),
      viewportHeight: vpH,
      containerTop: 0,
      containerHeight: vpH,
    };
  })();`
}

export const RESTORE_LONG_CAPTURE_SCRIPT = `(() => {
  const st = globalThis.__mulspaceLongCaptureState;
  if (!st) return;
  try {
    if (Array.isArray(st.hidden)) {
      for (const item of st.hidden) {
        if (item && item.el && item.el.isConnected) {
          item.el.style.visibility = item.prevVisibility || '';
        }
      }
    }
    if (st.kind === 'container' && st.container && st.container.isConnected) {
      st.container.scrollTop = st.origY || 0;
      st.container.style.scrollBehavior = st.origBehavior || '';
    } else if (st.kind === 'window') {
      window.scrollTo(st.origX || 0, st.origY || 0);
      if (document.documentElement) document.documentElement.style.scrollBehavior = st.origDocBehavior || '';
      if (document.body) document.body.style.scrollBehavior = st.origBodyBehavior || '';
    }
  } finally {
    delete globalThis.__mulspaceLongCaptureState;
  }
})();`

export interface FullPageCaptureClip {
  x: number
  y: number
  width: number
  height: number
  scale: number
}

export function computeFullPageCaptureClip(
  contentWidth: number,
  contentHeight: number,
  deviceScaleFactor = 1,
): FullPageCaptureClip {
  const safeW = Number.isFinite(contentWidth) && contentWidth > 0 ? Math.ceil(contentWidth) : 1
  const safeH = Number.isFinite(contentHeight) && contentHeight > 0 ? Math.ceil(contentHeight) : 1
  const width = Math.min(MAX_FULL_PAGE_WIDTH, Math.max(1, safeW))
  const height = Math.min(MAX_FULL_PAGE_HEIGHT, Math.max(1, safeH))
  const safeDpr = Number.isFinite(deviceScaleFactor) && deviceScaleFactor > 0 ? deviceScaleFactor : 1
  const scale = height > HIGH_DPI_MAX_HEIGHT ? 1 : Math.min(2, Math.max(1, safeDpr))

  return {
    x: 0,
    y: 0,
    width,
    height,
    scale,
  }
}

export function formatCaptureTimestamp(date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

export function buildCaptureFilename(
  prefix: 'long' | 'shot' | 'crop' | 'rec',
  ext: 'png' | 'webm',
  date = new Date(),
): string {
  return `mulspace-${prefix}-${formatCaptureTimestamp(date)}.${ext}`
}

export function sanitizeCaptureFilename(
  suggestedName: string | undefined,
  fallback: string,
  expectedExt: 'png' | 'webm',
): string {
  if (!suggestedName || !suggestedName.trim()) {
    return fallback
  }
  const base = basename(suggestedName.trim().replace(/\\/g, '/'))
  const cleaned = base
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 180)
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  const suffix = `.${expectedExt}`
  if (cleaned.toLowerCase().endsWith(suffix)) {
    return cleaned
  }
  return `${cleaned}${suffix}`
}

export function resolveCaptureSaveDir(
  configuredDir: string | undefined,
  fallbackDir: string,
): string {
  const trimmed = configuredDir?.trim()
  return trimmed && trimmed.length > 0 ? trimmed : fallbackDir
}

export async function resolveUniqueCapturePath(dir: string, filename: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const dotIdx = filename.lastIndexOf('.')
  const stem = dotIdx > 0 ? filename.slice(0, dotIdx) : filename
  const ext = dotIdx > 0 ? filename.slice(dotIdx) : ''

  for (let index = 1; index <= 999; index++) {
    const candidateName = index === 1 ? filename : `${stem}-${index}${ext}`
    const candidatePath = join(dir, candidateName)
    try {
      await access(candidatePath)
    } catch {
      return candidatePath
    }
  }
  return join(dir, `${stem}-${Date.now()}${ext}`)
}
