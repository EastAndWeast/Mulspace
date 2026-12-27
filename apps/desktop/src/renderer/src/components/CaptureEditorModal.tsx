import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Circle,
  Copy,
  Crop,
  Download,
  Eye,
  Grid2x2,
  Maximize2,
  MoveVertical,
  Pencil,
  Redo2,
  RotateCcw,
  Square,
  Type,
  Undo2,
  X,
} from 'lucide-react'
import {
  clampCropRect,
  createEditorHistory,
  drawAnnotationOnContext,
  mapClientPointToImage,
  normalizeRect,
  pushEditorHistory,
  redoEditorHistory,
  shouldUseScrollableFitWidth,
  undoEditorHistory,
  type CaptureAnnotation,
  type CaptureEditorHistory,
  type CaptureTool,
  type Point2D,
  type Rect2D,
} from '../utils/capture-editor.js'

export interface CapturedPreviewItem {
  dataUrl: string
  prefix: 'long' | 'shot' | 'crop'
  label: string
  width: number
  height: number
  startInEditMode?: boolean
}

export interface CaptureEditorModalProps {
  item: CapturedPreviewItem | null
  saveDir: string
  onClose: () => void
  onCopyDataUrl: (
    dataUrl: string,
    item: CapturedPreviewItem,
    dims: { width: number; height: number },
  ) => Promise<void>
  onDownloadDataUrl: (
    dataUrl: string,
    item: CapturedPreviewItem,
    dims: { width: number; height: number },
  ) => Promise<void>
}

const COLOR_SWATCHES = [
  { color: '#ef4444', label: '红色' },
  { color: '#f59e0b', label: '琥珀黄' },
  { color: '#22c55e', label: '绿色' },
  { color: '#3b82f6', label: '蓝色' },
  { color: '#ffffff', label: '白色' },
  { color: '#0f172a', label: '深黑' },
]

const STROKE_SIZES = [
  { size: 3, label: '细' },
  { size: 5, label: '中' },
  { size: 9, label: '粗' },
]

const TOOL_ITEMS: Array<{ id: CaptureTool; label: string }> = [
  { id: 'rect', label: '矩形' },
  { id: 'ellipse', label: '椭圆' },
  { id: 'arrow', label: '箭头' },
  { id: 'pen', label: '画笔' },
  { id: 'mosaic', label: '马赛克' },
  { id: 'text', label: '文字' },
  { id: 'crop', label: '裁剪' },
]

function renderToolIcon(tool: CaptureTool) {
  switch (tool) {
    case 'rect':
      return <Square size={14} />
    case 'ellipse':
      return <Circle size={14} />
    case 'arrow':
      return <ArrowUpRight size={14} />
    case 'pen':
      return <Pencil size={14} />
    case 'mosaic':
      return <Grid2x2 size={14} />
    case 'text':
      return <Type size={14} />
    case 'crop':
      return <Crop size={14} />
  }
}

export function CaptureEditorModal({
  item,
  saveDir,
  onClose,
  onCopyDataUrl,
  onDownloadDataUrl,
}: CaptureEditorModalProps) {
  const [editing, setEditing] = useState(false)
  const [fitMode, setFitMode] = useState<'width' | 'contain'>('contain')
  const [activeTool, setActiveTool] = useState<CaptureTool>('rect')
  const [activeColor, setActiveColor] = useState('#ef4444')
  const [strokeWidth, setStrokeWidth] = useState(5)
  const [history, setHistory] = useState<CaptureEditorHistory | null>(null)
  const [draftAnnotation, setDraftAnnotation] = useState<CaptureAnnotation | null>(null)
  const [cropDraft, setCropDraft] = useState<Rect2D | null>(null)
  const [textDraft, setTextDraft] = useState<{ x: number; y: number; value: string } | null>(null)
  const [imageReadySeq, setImageReadySeq] = useState(0)
  const [busyAction, setBusyAction] = useState<'copy' | 'download' | null>(null)

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const loadedImageRef = useRef<HTMLImageElement | null>(null)
  const loadedImageUrlRef = useRef<string | null>(null)
  const dragStartRef = useRef<Point2D | null>(null)
  const textInputRef = useRef<HTMLInputElement | null>(null)
  const textDraftRef = useRef<{ x: number; y: number; value: string } | null>(null)
  textDraftRef.current = textDraft

  useEffect(() => {
    if (!item) {
      setHistory(null)
      setDraftAnnotation(null)
      setCropDraft(null)
      setTextDraft(null)
      loadedImageRef.current = null
      loadedImageUrlRef.current = null
      return
    }
    setEditing(Boolean(item.startInEditMode))
    setFitMode(shouldUseScrollableFitWidth(item.width, item.height) ? 'width' : 'contain')
    setActiveTool('rect')
    setDraftAnnotation(null)
    setCropDraft(null)
    setTextDraft(null)
    setHistory(
      createEditorHistory({
        imageDataUrl: item.dataUrl,
        width: item.width,
        height: item.height,
        annotations: [],
      }),
    )
  }, [item])

  const present = history?.present ?? null
  const scaleFactor = useMemo(() => {
    if (!present || present.width <= 0) return 1
    return Math.max(1, Math.min(2, present.width / 1280))
  }, [present])

  useEffect(() => {
    if (!present) return
    if (loadedImageUrlRef.current === present.imageDataUrl && loadedImageRef.current) {
      setImageReadySeq((s) => s + 1)
      return
    }
    let cancelled = false
    const img = new Image()
    img.onload = () => {
      if (cancelled) return
      loadedImageRef.current = img
      loadedImageUrlRef.current = present.imageDataUrl
      if (
        img.naturalWidth > 0 &&
        img.naturalHeight > 0 &&
        (present.width !== img.naturalWidth || present.height !== img.naturalHeight) &&
        present.annotations.length === 0
      ) {
        setHistory((prev) =>
          prev && prev.present.imageDataUrl === present.imageDataUrl
            ? {
                ...prev,
                present: {
                  ...prev.present,
                  width: img.naturalWidth,
                  height: img.naturalHeight,
                },
              }
            : prev,
        )
      }
      setImageReadySeq((s) => s + 1)
    }
    img.src = present.imageDataUrl
    return () => {
      cancelled = true
    }
  }, [present?.imageDataUrl])

  const redrawCanvas = useCallback((): void => {
    const canvas = canvasRef.current
    const img = loadedImageRef.current
    if (!canvas || !present || !img || loadedImageUrlRef.current !== present.imageDataUrl) {
      return
    }
    if (canvas.width !== present.width) canvas.width = present.width
    if (canvas.height !== present.height) canvas.height = present.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, 0, 0, present.width, present.height)
    for (const ann of present.annotations) {
      drawAnnotationOnContext(ctx, ann.tool === 'mosaic' ? canvas : img, ann, scaleFactor)
    }
    if (draftAnnotation) {
      drawAnnotationOnContext(
        ctx,
        draftAnnotation.tool === 'mosaic' ? canvas : img,
        draftAnnotation,
        scaleFactor,
      )
    }
  }, [draftAnnotation, present, scaleFactor])

  useEffect(() => {
    redrawCanvas()
  }, [redrawCanvas, imageReadySeq])

  useEffect(() => {
    if (textDraft) {
      window.requestAnimationFrame(() => textInputRef.current?.focus())
    }
  }, [textDraft])

  const exportCompositePng = useCallback(
    async (extraAnnotation?: CaptureAnnotation | null): Promise<{
      dataUrl: string
      width: number
      height: number
    } | null> => {
      if (!present) return null
      const canvas = canvasRef.current
      const img = loadedImageRef.current
      if (canvas && img && loadedImageUrlRef.current === present.imageDataUrl) {
        redrawCanvas()
        if (extraAnnotation) {
          const ctx = canvas.getContext('2d')
          if (ctx) {
            drawAnnotationOnContext(
              ctx,
              extraAnnotation.tool === 'mosaic' ? canvas : img,
              extraAnnotation,
              scaleFactor,
            )
          }
        }
        return {
          dataUrl: canvas.toDataURL('image/png'),
          width: present.width,
          height: present.height,
        }
      }
      return {
        dataUrl: present.imageDataUrl,
        width: present.width,
        height: present.height,
      }
    },
    [present, redrawCanvas, scaleFactor],
  )

  const commitTextDraft = useCallback((): CaptureAnnotation | null => {
    const draft = textDraftRef.current
    textDraftRef.current = null
    if (!draft || !present) {
      setTextDraft(null)
      return null
    }
    const clean = draft.value.trim()
    let created: CaptureAnnotation | null = null
    if (clean) {
      created = {
        id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        tool: 'text',
        x: draft.x,
        y: draft.y,
        text: clean,
        color: activeColor,
        fontSize: Math.max(18, strokeWidth * 4 + 8),
      }
      const nextAnn = created
      setHistory((prev) =>
        prev
          ? pushEditorHistory(prev, {
              ...prev.present,
              annotations: [...prev.present.annotations, nextAnn],
            })
          : prev,
      )
    }
    setTextDraft(null)
    return created
  }, [activeColor, present, strokeWidth])

  const applyCropSelection = useCallback((): void => {
    if (!cropDraft || !present) return
    const clamped = clampCropRect(cropDraft, present.width, present.height)
    if (!clamped) {
      setCropDraft(null)
      return
    }
    const sourceCanvas = canvasRef.current
    const img = loadedImageRef.current
    if (!sourceCanvas || !img) return
    redrawCanvas()
    const outCanvas = document.createElement('canvas')
    outCanvas.width = clamped.w
    outCanvas.height = clamped.h
    const outCtx = outCanvas.getContext('2d')
    if (!outCtx) return
    outCtx.drawImage(
      sourceCanvas,
      clamped.x,
      clamped.y,
      clamped.w,
      clamped.h,
      0,
      0,
      clamped.w,
      clamped.h,
    )
    const croppedUrl = outCanvas.toDataURL('image/png')
    setHistory((prev) =>
      prev
        ? pushEditorHistory(prev, {
            imageDataUrl: croppedUrl,
            width: clamped.w,
            height: clamped.h,
            annotations: [],
          })
        : prev,
    )
    setFitMode(shouldUseScrollableFitWidth(clamped.w, clamped.h) ? 'width' : 'contain')
    setCropDraft(null)
  }, [cropDraft, present, redrawCanvas])

  const handleUndo = useCallback((): void => {
    dragStartRef.current = null
    textDraftRef.current = null
    setDraftAnnotation(null)
    setCropDraft(null)
    setTextDraft(null)
    setHistory((prev) => (prev ? undoEditorHistory(prev) : prev))
  }, [])

  const handleRedo = useCallback((): void => {
    dragStartRef.current = null
    textDraftRef.current = null
    setDraftAnnotation(null)
    setCropDraft(null)
    setTextDraft(null)
    setHistory((prev) => (prev ? redoEditorHistory(prev) : prev))
  }, [])

  const handleResetAll = useCallback((): void => {
    if (!item) return
    dragStartRef.current = null
    textDraftRef.current = null
    setDraftAnnotation(null)
    setCropDraft(null)
    setTextDraft(null)
    setHistory((prev) => {
      if (!prev) return prev
      const isAlreadyOriginal =
        prev.present.imageDataUrl === item.dataUrl &&
        prev.present.width === item.width &&
        prev.present.height === item.height &&
        prev.present.annotations.length === 0
      if (isAlreadyOriginal) return prev
      return pushEditorHistory(prev, {
        imageDataUrl: item.dataUrl,
        width: item.width,
        height: item.height,
        annotations: [],
      })
    })
    setFitMode(shouldUseScrollableFitWidth(item.width, item.height) ? 'width' : 'contain')
  }, [item])

  const handleCopyAndClose = useCallback(async (): Promise<void> => {
    if (!item || busyAction) return
    const committed = textDraftRef.current ? commitTextDraft() : null
    setBusyAction('copy')
    try {
      const exported = await exportCompositePng(committed)
      if (!exported) return
      await onCopyDataUrl(exported.dataUrl, item, {
        width: exported.width,
        height: exported.height,
      })
      onClose()
    } catch {
      // Keep editor open if copy fails so annotations are not lost
    } finally {
      setBusyAction(null)
    }
  }, [busyAction, commitTextDraft, exportCompositePng, item, onClose, onCopyDataUrl])

  const handleDownloadAndClose = useCallback(async (): Promise<void> => {
    if (!item || busyAction) return
    const committed = textDraftRef.current ? commitTextDraft() : null
    setBusyAction('download')
    try {
      const exported = await exportCompositePng(committed)
      if (!exported) return
      await onDownloadDataUrl(exported.dataUrl, item, {
        width: exported.width,
        height: exported.height,
      })
      onClose()
    } catch {
      // Keep editor open if download fails so annotations are not lost
    } finally {
      setBusyAction(null)
    }
  }, [busyAction, commitTextDraft, exportCompositePng, item, onClose, onDownloadDataUrl])

  useEffect(() => {
    if (!item) return
    const onKeyDown = (e: KeyboardEvent): void => {
      const typingInInput =
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement

      if (e.key === 'Escape') {
        e.stopPropagation()
        if (textDraftRef.current) {
          textDraftRef.current = null
          setTextDraft(null)
          return
        }
        if (cropDraft) {
          setCropDraft(null)
          return
        }
        onClose()
        return
      }

      if (typingInInput) return

      if (editing && e.key === 'Enter' && cropDraft && cropDraft.w >= 4 && cropDraft.h >= 4) {
        e.preventDefault()
        applyCropSelection()
        return
      }

      const mod = e.metaKey || e.ctrlKey
      if (!mod) return

      if (editing && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) {
          handleRedo()
        } else {
          handleUndo()
        }
        return
      }
      if (editing && !e.metaKey && e.key.toLowerCase() === 'y') {
        e.preventDefault()
        handleRedo()
        return
      }
      if (e.key.toLowerCase() === 'c') {
        e.preventDefault()
        void handleCopyAndClose()
        return
      }
      if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handleDownloadAndClose()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [
    applyCropSelection,
    cropDraft,
    editing,
    handleCopyAndClose,
    handleDownloadAndClose,
    handleRedo,
    handleUndo,
    item,
    onClose,
  ])

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!editing || !present || e.button !== 0) return
    const canvas = canvasRef.current
    if (!canvas) return

    if (textDraftRef.current) {
      commitTextDraft()
      return
    }

    const bounds = canvas.getBoundingClientRect()
    const pt = mapClientPointToImage(e.clientX, e.clientY, bounds, present.width, present.height)

    if (activeTool === 'text') {
      const nextDraft = { x: pt.x, y: pt.y, value: '' }
      textDraftRef.current = nextDraft
      setTextDraft(nextDraft)
      return
    }

    dragStartRef.current = pt
    try {
      canvas.setPointerCapture(e.pointerId)
    } catch {
      // Ignore pointer capture errors on synthetic/unsupported pointers
    }

    if (activeTool === 'crop') {
      setCropDraft({ x: pt.x, y: pt.y, w: 0, h: 0 })
      return
    }

    const id = `ann-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    if (activeTool === 'rect' || activeTool === 'ellipse') {
      setDraftAnnotation({
        id,
        tool: activeTool,
        rect: { x: pt.x, y: pt.y, w: 0, h: 0 },
        color: activeColor,
        strokeWidth,
      })
    } else if (activeTool === 'arrow') {
      setDraftAnnotation({
        id,
        tool: 'arrow',
        from: pt,
        to: pt,
        color: activeColor,
        strokeWidth,
      })
    } else if (activeTool === 'pen') {
      setDraftAnnotation({
        id,
        tool: 'pen',
        points: [pt],
        color: activeColor,
        strokeWidth,
      })
    } else if (activeTool === 'mosaic') {
      setDraftAnnotation({
        id,
        tool: 'mosaic',
        rect: { x: pt.x, y: pt.y, w: 0, h: 0 },
        blockSize: Math.max(10, strokeWidth * 2 + 4),
      })
    }
  }

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!editing || !present || !dragStartRef.current) return
    const canvas = canvasRef.current
    if (!canvas) return
    const bounds = canvas.getBoundingClientRect()
    const pt = mapClientPointToImage(e.clientX, e.clientY, bounds, present.width, present.height)
    const start = dragStartRef.current

    if (activeTool === 'crop') {
      setCropDraft(normalizeRect(start, pt))
      return
    }

    setDraftAnnotation((prev) => {
      if (!prev) return prev
      if (prev.tool === 'rect' || prev.tool === 'ellipse' || prev.tool === 'mosaic') {
        return { ...prev, rect: normalizeRect(start, pt) }
      }
      if (prev.tool === 'arrow') {
        return { ...prev, to: pt }
      }
      if (prev.tool === 'pen') {
        const last = prev.points[prev.points.length - 1]
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 1.5) {
          return prev
        }
        return { ...prev, points: [...prev.points, pt] }
      }
      return prev
    })
  }

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!dragStartRef.current) return
    dragStartRef.current = null
    const canvas = canvasRef.current
    if (canvas && canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId)
    }

    if (activeTool === 'crop') {
      setCropDraft((prev) => {
        if (!prev || !present) return null
        return clampCropRect(prev, present.width, present.height)
      })
      return
    }

    if (!draftAnnotation) return
    const isMeaningful =
      draftAnnotation.tool === 'pen'
        ? draftAnnotation.points.length >= 1
        : draftAnnotation.tool === 'arrow'
          ? Math.hypot(
              draftAnnotation.to.x - draftAnnotation.from.x,
              draftAnnotation.to.y - draftAnnotation.from.y,
            ) >= 4
          : draftAnnotation.tool === 'text'
            ? draftAnnotation.text.trim().length > 0
            : draftAnnotation.rect.w >= 4 && draftAnnotation.rect.h >= 4

    if (isMeaningful) {
      setHistory((prev) =>
        prev
          ? pushEditorHistory(prev, {
              ...prev.present,
              annotations: [...prev.present.annotations, draftAnnotation],
            })
          : prev,
      )
    }
    setDraftAnnotation(null)
  }

  if (!item || !present || !history) return null

  const hasModifications =
    history.past.length > 0 || present.annotations.length > 0 || present.width !== item.width || present.height !== item.height

  return (
    <div
      className="wb-capture-studio"
      role="dialog"
      aria-modal="true"
      aria-label={`${item.label}预览与编辑`}
      data-capture-studio="true"
      data-capture-editing={editing ? 'true' : 'false'}
    >
      <header className="wb-capture-studio__header">
        <div className="wb-capture-studio__title-group">
          <span className="wb-capture-studio__title">{item.label}</span>
          <span className="wb-capture-studio__dims">
            {present.width} × {present.height}
          </span>
          {hasModifications ? (
            <span className="wb-capture-studio__badge">已编辑</span>
          ) : null}
        </div>

        {editing ? (
          <div className="wb-capture-studio__toolbar" role="toolbar" aria-label="标注与裁剪工具">
            <div className="wb-capture-studio__group">
              {TOOL_ITEMS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`wb-capture-tool-btn${activeTool === t.id ? ' is-active' : ''}`}
                  title={t.label}
                  onClick={() => {
                    dragStartRef.current = null
                    setDraftAnnotation(null)
                    if (textDraftRef.current) commitTextDraft()
                    if (t.id !== 'crop') setCropDraft(null)
                    setActiveTool(t.id)
                  }}
                >
                  {renderToolIcon(t.id)}
                  <span>{t.label}</span>
                </button>
              ))}
            </div>

            <span className="wb-capture-studio__divider" aria-hidden="true" />

            <div className="wb-capture-studio__group" role="group" aria-label="画笔颜色">
              {COLOR_SWATCHES.map((swatch) => (
                <button
                  key={swatch.color}
                  type="button"
                  className={`wb-capture-swatch${activeColor === swatch.color ? ' is-active' : ''}`}
                  style={{ backgroundColor: swatch.color }}
                  title={swatch.label}
                  aria-label={swatch.label}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setActiveColor(swatch.color)}
                />
              ))}
            </div>

            <div className="wb-capture-studio__group" role="group" aria-label="线条粗细">
              {STROKE_SIZES.map((s) => (
                <button
                  key={s.size}
                  type="button"
                  className={`wb-capture-size-btn${strokeWidth === s.size ? ' is-active' : ''}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setStrokeWidth(s.size)}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <span className="wb-capture-studio__divider" aria-hidden="true" />

            <div className="wb-capture-studio__group">
              <button
                type="button"
                className="wb-capture-tool-btn"
                disabled={history.past.length === 0}
                title="撤销 (Ctrl/⌘+Z)"
                onClick={handleUndo}
              >
                <Undo2 size={14} />
              </button>
              <button
                type="button"
                className="wb-capture-tool-btn"
                disabled={history.future.length === 0}
                title="重做 (Ctrl/⌘+Shift+Z)"
                onClick={handleRedo}
              >
                <Redo2 size={14} />
              </button>
              <button
                type="button"
                className="wb-capture-tool-btn"
                disabled={!hasModifications}
                title="恢复原始截图"
                onClick={handleResetAll}
              >
                <RotateCcw size={14} />
              </button>
            </div>
          </div>
        ) : (
          <div className="wb-capture-studio__hint">
            请选择复制到剪贴板、保存到本地或进入编辑（支持标注、打码与二次裁剪）
          </div>
        )}

        <div className="wb-capture-studio__right">
          <button
            type="button"
            className="wb-capture-tool-btn"
            title={fitMode === 'width' ? '切换为整图一屏适应' : '切换为适应宽度滚动查看'}
            onClick={() => setFitMode((prev) => (prev === 'width' ? 'contain' : 'width'))}
          >
            {fitMode === 'width' ? <Maximize2 size={14} /> : <MoveVertical size={14} />}
            <span>{fitMode === 'width' ? '整图查看' : '适应宽度'}</span>
          </button>
          <button
            type="button"
            className="wb-capture-tool-btn"
            title="关闭 (Esc)"
            aria-label="关闭截图预览"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>
      </header>

      <div className={`wb-capture-studio__stage wb-capture-studio__stage--${fitMode}`}>
        <div
          className={`wb-capture-canvas-box wb-capture-canvas-box--${fitMode}`}
          style={{
            aspectRatio: `${present.width} / ${present.height}`,
            ...(fitMode === 'width'
              ? { maxWidth: `min(100%, 980px, ${present.width}px)` }
              : {}),
          }}
        >
          <canvas
            ref={canvasRef}
            className={`wb-capture-canvas${editing ? ' is-editing' : ''}${
              editing && activeTool === 'text' ? ' is-text-tool' : ''
            }`}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={() => {
              dragStartRef.current = null
              setDraftAnnotation(null)
              setCropDraft(null)
            }}
            onLostPointerCapture={() => {
              if (dragStartRef.current) {
                dragStartRef.current = null
                setDraftAnnotation(null)
              }
            }}
          />

          {editing && cropDraft && cropDraft.w >= 4 && cropDraft.h >= 4 ? (() => {
            const cssH = canvasRef.current?.clientHeight || present.height
            const cssW = canvasRef.current?.clientWidth || present.width
            const topRoomPx = (cropDraft.y / present.height) * cssH
            const bottomRoomPx = ((present.height - (cropDraft.y + cropDraft.h)) / present.height) * cssH
            const rightEdgePx = ((cropDraft.x + cropDraft.w) / present.width) * cssW
            const leftEdgeRoomPx = ((present.width - cropDraft.x) / present.width) * cssW
            const dimsInside = topRoomPx < 30
            const dimsAlignRight = leftEdgeRoomPx < 96
            const actionsInside = bottomRoomPx < 38
            const actionsAlignLeft = rightEdgePx < 164
            return (
              <div
                className="wb-capture-crop-rect"
                style={{
                  left: `${(cropDraft.x / present.width) * 100}%`,
                  top: `${(cropDraft.y / present.height) * 100}%`,
                  width: `${(cropDraft.w / present.width) * 100}%`,
                  height: `${(cropDraft.h / present.height) * 100}%`,
                }}
              >
                <span
                  className={`wb-capture-crop-rect__dims${
                    dimsInside ? ' wb-capture-crop-rect__dims--inside' : ''
                  }${dimsAlignRight ? ' wb-capture-crop-rect__dims--align-right' : ''}`}
                >
                  {Math.round(cropDraft.w)} × {Math.round(cropDraft.h)}
                </span>
                <div
                  className={`wb-capture-crop-rect__actions${
                    actionsInside ? ' wb-capture-crop-rect__actions--inside' : ''
                  }${actionsAlignLeft ? ' wb-capture-crop-rect__actions--align-left' : ''}`}
                >
                  <button
                    type="button"
                    className="wb-capture-crop-pill wb-capture-crop-pill--apply"
                    onClick={applyCropSelection}
                  >
                    <Check size={12} />
                    应用裁剪
                  </button>
                  <button
                    type="button"
                    className="wb-capture-crop-pill"
                    onClick={() => setCropDraft(null)}
                  >
                    <X size={12} />
                    取消
                  </button>
                </div>
              </div>
            )
          })() : null}

          {editing && textDraft ? (
            <input
              ref={textInputRef}
              type="text"
              className={`wb-capture-text-input${
                activeColor.toLowerCase() === '#0f172a' ? ' wb-capture-text-input--light' : ''
              }`}
              style={{
                left: `${(textDraft.x / present.width) * 100}%`,
                top: `${Math.min(88, (textDraft.y / present.height) * 100)}%`,
                transform:
                  textDraft.x / present.width > 0.72
                    ? 'translate(-100%, -2px)'
                    : 'translateY(-2px)',
                color: activeColor,
                fontSize: `${Math.max(
                  12,
                  Math.min(
                    36,
                    Math.round(
                      Math.max(18, strokeWidth * 4 + 8) *
                        scaleFactor *
                        ((canvasRef.current?.clientWidth || present.width) / present.width),
                    ),
                  ),
                )}px`,
              }}
              value={textDraft.value}
              placeholder="输入标注文字，Enter 确认"
              onChange={(e) => {
                const next = { ...textDraft, value: e.target.value }
                textDraftRef.current = next
                setTextDraft(next)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  commitTextDraft()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  textDraftRef.current = null
                  setTextDraft(null)
                }
              }}
              onBlur={commitTextDraft}
            />
          ) : null}
        </div>
      </div>

      <footer className="wb-capture-studio__dock">
        {editing ? (
          <button
            type="button"
            className="wb-capture-dock-btn"
            disabled={busyAction !== null}
            onClick={() => {
              dragStartRef.current = null
              setDraftAnnotation(null)
              if (textDraftRef.current) commitTextDraft()
              setCropDraft(null)
              setEditing(false)
            }}
          >
            <Eye size={15} />
            <span>返回预览</span>
          </button>
        ) : (
          <button
            type="button"
            className="wb-capture-dock-btn"
            disabled={busyAction !== null}
            onClick={() => setEditing(true)}
          >
            <Pencil size={15} />
            <span>编辑</span>
          </button>
        )}

        <button
          type="button"
          className="wb-capture-dock-btn wb-capture-dock-btn--primary"
          disabled={busyAction !== null}
          title="复制图片到系统剪贴板 (Ctrl/⌘+C)"
          onClick={() => void handleCopyAndClose()}
        >
          <Copy size={15} />
          <span>{busyAction === 'copy' ? '复制中…' : '复制到剪贴板'}</span>
        </button>

        <button
          type="button"
          className="wb-capture-dock-btn"
          disabled={busyAction !== null}
          title={`保存 PNG 到：${saveDir || '默认下载目录'} (Ctrl/⌘+S)`}
          onClick={() => void handleDownloadAndClose()}
        >
          <Download size={15} />
          <span>{busyAction === 'download' ? '下载中…' : '下载'}</span>
        </button>

        <button
          type="button"
          className="wb-capture-dock-btn wb-capture-dock-btn--ghost"
          disabled={busyAction !== null}
          onClick={onClose}
        >
          <X size={15} />
          <span>关闭</span>
        </button>
      </footer>
    </div>
  )
}
