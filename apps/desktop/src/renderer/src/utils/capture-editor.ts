export type CaptureTool = 'rect' | 'ellipse' | 'arrow' | 'pen' | 'mosaic' | 'text' | 'crop'

export interface Point2D {
  x: number
  y: number
}

export interface Rect2D {
  x: number
  y: number
  w: number
  h: number
}

export type CaptureAnnotation =
  | {
      id: string
      tool: 'rect' | 'ellipse'
      rect: Rect2D
      color: string
      strokeWidth: number
    }
  | {
      id: string
      tool: 'arrow'
      from: Point2D
      to: Point2D
      color: string
      strokeWidth: number
    }
  | {
      id: string
      tool: 'pen'
      points: Point2D[]
      color: string
      strokeWidth: number
    }
  | {
      id: string
      tool: 'mosaic'
      rect: Rect2D
      blockSize: number
    }
  | {
      id: string
      tool: 'text'
      x: number
      y: number
      text: string
      color: string
      fontSize: number
    }

export interface CaptureEditorSnapshot {
  imageDataUrl: string
  width: number
  height: number
  annotations: CaptureAnnotation[]
}

export interface CaptureEditorHistory {
  past: CaptureEditorSnapshot[]
  present: CaptureEditorSnapshot
  future: CaptureEditorSnapshot[]
}

/** Normalize any two opposite drag points into a non-negative width/height rectangle. */
export function normalizeRect(start: Point2D, end: Point2D): Rect2D {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  }
}

/** Clamp a crop rectangle to integer image bounds; returns null if the resulting region is too small. */
export function clampCropRect(
  rect: Rect2D,
  naturalWidth: number,
  naturalHeight: number,
): Rect2D | null {
  if (naturalWidth <= 0 || naturalHeight <= 0) return null
  const left = Math.max(0, Math.min(naturalWidth, Math.round(rect.x)))
  const top = Math.max(0, Math.min(naturalHeight, Math.round(rect.y)))
  const right = Math.max(0, Math.min(naturalWidth, Math.round(rect.x + rect.w)))
  const bottom = Math.max(0, Math.min(naturalHeight, Math.round(rect.y + rect.h)))
  const w = right - left
  const h = bottom - top
  if (w < 4 || h < 4) return null
  return { x: left, y: top, w, h }
}

/** Map a DOM pointer position onto clamped natural image pixel coordinates. */
export function mapClientPointToImage(
  clientX: number,
  clientY: number,
  bounds: { left: number; top: number; width: number; height: number },
  naturalWidth: number,
  naturalHeight: number,
): Point2D {
  if (bounds.width <= 0 || bounds.height <= 0 || naturalWidth <= 0 || naturalHeight <= 0) {
    return { x: 0, y: 0 }
  }
  const rawX = ((clientX - bounds.left) / bounds.width) * naturalWidth
  const rawY = ((clientY - bounds.top) / bounds.height) * naturalHeight
  return {
    x: Math.max(0, Math.min(naturalWidth, rawX)),
    y: Math.max(0, Math.min(naturalHeight, rawY)),
  }
}

/** Compute the two wing points for an arrowhead terminating at `to`. */
export function computeArrowHead(
  from: Point2D,
  to: Point2D,
  headLength: number,
): [Point2D, Point2D] {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const angle = dx === 0 && dy === 0 ? 0 : Math.atan2(dy, dx)
  const wingSpread = Math.PI / 6
  const left: Point2D = {
    x: to.x - headLength * Math.cos(angle - wingSpread),
    y: to.y - headLength * Math.sin(angle - wingSpread),
  }
  const right: Point2D = {
    x: to.x - headLength * Math.cos(angle + wingSpread),
    y: to.y - headLength * Math.sin(angle + wingSpread),
  }
  return [left, right]
}

/** Tall captures (such as long full-page screenshots) default to scrollable fit-width mode. */
export function shouldUseScrollableFitWidth(width: number, height: number): boolean {
  return width > 0 && height / width > 1.6
}

export function createEditorHistory(initial: CaptureEditorSnapshot): CaptureEditorHistory {
  return {
    past: [],
    present: initial,
    future: [],
  }
}

export function pushEditorHistory(
  history: CaptureEditorHistory,
  next: CaptureEditorSnapshot,
  maxEntries = 30,
): CaptureEditorHistory {
  const nextPast = [...history.past, history.present]
  const trimmedPast =
    nextPast.length > maxEntries ? nextPast.slice(nextPast.length - maxEntries) : nextPast
  return {
    past: trimmedPast,
    present: next,
    future: [],
  }
}

export function undoEditorHistory(history: CaptureEditorHistory): CaptureEditorHistory {
  if (history.past.length === 0) return history
  const previous = history.past[history.past.length - 1]!
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  }
}

export function redoEditorHistory(history: CaptureEditorHistory): CaptureEditorHistory {
  if (history.future.length === 0) return history
  const next = history.future[0]!
  return {
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  }
}

function drawMosaicRect(
  ctx: CanvasRenderingContext2D,
  baseImage: CanvasImageSource,
  rect: Rect2D,
  blockSize: number,
  scaleFactor: number,
): void {
  const canvasW = ctx.canvas.width
  const canvasH = ctx.canvas.height
  const clamped = clampCropRect(rect, canvasW, canvasH)
  if (!clamped) return

  const effectiveBlock = Math.max(6, Math.round(blockSize * scaleFactor))
  const tinyW = Math.max(1, Math.ceil(clamped.w / effectiveBlock))
  const tinyH = Math.max(1, Math.ceil(clamped.h / effectiveBlock))

  const offscreen = document.createElement('canvas')
  offscreen.width = tinyW
  offscreen.height = tinyH
  const offCtx = offscreen.getContext('2d')
  if (!offCtx) return

  // Sample directly from the current canvas / base image so mosaic respects prior edits cleanly.
  offCtx.imageSmoothingEnabled = true
  offCtx.drawImage(
    baseImage,
    clamped.x,
    clamped.y,
    clamped.w,
    clamped.h,
    0,
    0,
    tinyW,
    tinyH,
  )

  ctx.save()
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(
    offscreen,
    0,
    0,
    tinyW,
    tinyH,
    clamped.x,
    clamped.y,
    clamped.w,
    clamped.h,
  )
  ctx.restore()
}

/** Render a single annotation onto a 2D canvas context using natural image coordinates. */
export function drawAnnotationOnContext(
  ctx: CanvasRenderingContext2D,
  baseImage: CanvasImageSource,
  annotation: CaptureAnnotation,
  scaleFactor = 1,
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  switch (annotation.tool) {
    case 'rect': {
      ctx.strokeStyle = annotation.color
      ctx.lineWidth = Math.max(1, annotation.strokeWidth * scaleFactor)
      ctx.strokeRect(
        annotation.rect.x,
        annotation.rect.y,
        annotation.rect.w,
        annotation.rect.h,
      )
      break
    }
    case 'ellipse': {
      const rx = annotation.rect.w / 2
      const ry = annotation.rect.h / 2
      if (rx >= 0.5 && ry >= 0.5) {
        ctx.strokeStyle = annotation.color
        ctx.lineWidth = Math.max(1, annotation.strokeWidth * scaleFactor)
        ctx.beginPath()
        ctx.ellipse(
          annotation.rect.x + rx,
          annotation.rect.y + ry,
          rx,
          ry,
          0,
          0,
          Math.PI * 2,
        )
        ctx.stroke()
      }
      break
    }
    case 'arrow': {
      const lw = Math.max(1, annotation.strokeWidth * scaleFactor)
      const headLength = Math.max(12 * scaleFactor, lw * 3.4)
      const dx = annotation.to.x - annotation.from.x
      const dy = annotation.to.y - annotation.from.y
      const dist = Math.hypot(dx, dy)
      const [left, right] = computeArrowHead(annotation.from, annotation.to, headLength)
      ctx.strokeStyle = annotation.color
      ctx.fillStyle = annotation.color
      ctx.lineWidth = lw
      const shaftTrim = headLength * 0.72
      if (dist > shaftTrim) {
        const ux = dx / dist
        const uy = dy / dist
        ctx.beginPath()
        ctx.moveTo(annotation.from.x, annotation.from.y)
        ctx.lineTo(annotation.to.x - ux * shaftTrim, annotation.to.y - uy * shaftTrim)
        ctx.stroke()
      }

      ctx.beginPath()
      ctx.moveTo(annotation.to.x, annotation.to.y)
      ctx.lineTo(left.x, left.y)
      ctx.lineTo(right.x, right.y)
      ctx.closePath()
      ctx.fill()
      break
    }
    case 'pen': {
      if (annotation.points.length === 0) break
      ctx.strokeStyle = annotation.color
      ctx.fillStyle = annotation.color
      ctx.lineWidth = Math.max(1, annotation.strokeWidth * scaleFactor)
      if (annotation.points.length === 1) {
        const pt = annotation.points[0]!
        ctx.beginPath()
        ctx.arc(pt.x, pt.y, ctx.lineWidth / 2, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.beginPath()
        ctx.moveTo(annotation.points[0]!.x, annotation.points[0]!.y)
        for (let i = 1; i < annotation.points.length; i += 1) {
          ctx.lineTo(annotation.points[i]!.x, annotation.points[i]!.y)
        }
        ctx.stroke()
      }
      break
    }
    case 'mosaic': {
      drawMosaicRect(ctx, baseImage, annotation.rect, annotation.blockSize, scaleFactor)
      break
    }
    case 'text': {
      const size = Math.max(12, Math.round(annotation.fontSize * scaleFactor))
      ctx.font = `600 ${size}px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif`
      ctx.textBaseline = 'top'
      const isLightText =
        annotation.color.toLowerCase() === '#ffffff' || annotation.color.toLowerCase() === '#f8fafc'
      ctx.lineWidth = Math.max(2, Math.round(size * 0.14))
      ctx.strokeStyle = isLightText ? 'rgba(15, 23, 42, 0.85)' : 'rgba(255, 255, 255, 0.92)'
      ctx.strokeText(annotation.text, annotation.x, annotation.y)
      ctx.fillStyle = annotation.color
      ctx.fillText(annotation.text, annotation.x, annotation.y)
      break
    }
  }

  ctx.restore()
}
