import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CaptureSourceItem } from '@wb/contracts'
import { Button, Dialog, IconButton } from '@wb/ui-kit'
import {
  ArrowLeft,
  Camera,
  Copy,
  Crop,
  Download,
  FolderOpen,
  Mic,
  Pencil,
  RefreshCw,
  ScrollText,
  Video,
  X,
} from 'lucide-react'
import { formatRecDuration } from '../utils/format-duration.js'
import { formatIpcError } from '../utils/format-error.js'

export interface CaptureDialogProps {
  open: boolean
  recording: boolean
  recordingSeconds: number
  saveDir: string
  onClose: () => void
  onCaptureLongPage: () => Promise<void>
  onCaptureViewport: () => Promise<void>
  onStartRegionCapture: () => Promise<void>
  onStartRecording: (sourceId: string, includeMic: boolean) => Promise<void>
  onStopRecording: () => Promise<void>
  onPickSaveDir: () => Promise<void>
  onOpenSaveDir: () => Promise<void>
}

export { formatRecDuration }

export function CaptureDialog({
  open,
  recording,
  recordingSeconds,
  saveDir,
  onClose,
  onCaptureLongPage,
  onCaptureViewport,
  onStartRegionCapture,
  onStartRecording,
  onStopRecording,
  onPickSaveDir,
  onOpenSaveDir,
}: CaptureDialogProps) {
  const [mode, setMode] = useState<'main' | 'record'>('main')
  const [sources, setSources] = useState<CaptureSourceItem[]>([])
  const [selectedSourceId, setSelectedSourceId] = useState('')
  const [showAllWindows, setShowAllWindows] = useState(false)
  const [includeMic, setIncludeMic] = useState(false)
  const [loadingSources, setLoadingSources] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const loadSeqRef = useRef(0)

  const loadSources = useCallback(async (): Promise<void> => {
    const seq = ++loadSeqRef.current
    setLoadingSources(true)
    setError(null)
    try {
      const list = await window.browserApi.listCaptureSources()
      if (seq !== loadSeqRef.current) return
      setSources(list)
      const preferred =
        list.find((s) => s.kind === 'window' && /mulspace/i.test(s.name)) ??
        list.find((s) => s.kind === 'screen') ??
        list[0]
      if (preferred) {
        setSelectedSourceId((prev) =>
          prev && list.some((s) => s.id === prev) ? prev : preferred.id,
        )
      }
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setError(formatIpcError(err))
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingSources(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setError(null)
    setShowAllWindows(false)
    setMode(recording ? 'record' : 'main')
  }, [open, recording])

  useEffect(() => {
    if (open && mode === 'record' && !recording && sources.length === 0) {
      void loadSources()
    }
  }, [open, mode, recording, sources.length, loadSources])

  const primarySources = useMemo(() => {
    const essential = sources.filter(
      (s) => s.kind === 'screen' || /mulspace/i.test(s.name) || s.id === selectedSourceId,
    )
    return essential.length > 0 ? essential : sources.slice(0, 4)
  }, [sources, selectedSourceId])

  const displayedSources = showAllWindows ? sources : primarySources
  const hiddenCount = Math.max(0, sources.length - displayedSources.length)

  const runAction = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title={recording || mode === 'record' ? '屏幕录制' : '截图与录屏'}
      onClose={onClose}
      backdropClassName="wb-capture-backdrop"
    >
      {error ? <div className="wb-multab-error">{error}</div> : null}

      {recording ? (
        <div className="wb-capture-recording-card">
          <div className="wb-capture-recording-status">
            <span className="wb-rec-pill__dot" aria-hidden="true" />
            <span>正在录屏 · {formatRecDuration(recordingSeconds)}</span>
          </div>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                await onStopRecording()
                onClose()
              })
            }
          >
            停止并保存
          </Button>
        </div>
      ) : mode === 'main' ? (
        <div className="wb-capture-actions" role="group" aria-label="截图与录屏操作">
          <button
            type="button"
            className="wb-capture-tile wb-capture-tile--primary"
            disabled={busy}
            onClick={() => void runAction(onCaptureLongPage)}
          >
            <ScrollText size={20} />
            <span className="wb-capture-tile__label">长截图</span>
            <span className="wb-capture-tile__tag">整页</span>
          </button>

          <button
            type="button"
            className="wb-capture-tile"
            disabled={busy}
            onClick={() => void runAction(onCaptureViewport)}
          >
            <Camera size={20} />
            <span className="wb-capture-tile__label">截屏</span>
            <span className="wb-capture-tile__tag">当前屏</span>
          </button>

          <button
            type="button"
            className="wb-capture-tile"
            disabled={busy}
            onClick={() => void runAction(onStartRegionCapture)}
          >
            <Crop size={20} />
            <span className="wb-capture-tile__label">选择截屏</span>
            <span className="wb-capture-tile__tag">框选</span>
          </button>

          <button
            type="button"
            className="wb-capture-tile"
            disabled={busy}
            onClick={() => setMode('record')}
          >
            <Video size={20} />
            <span className="wb-capture-tile__label">录屏</span>
            <span className="wb-capture-tile__tag">WebM</span>
          </button>
        </div>
      ) : (
        <div className="wb-capture-record-panel">
          <div className="wb-capture-rec-header">
            <button
              type="button"
              className="wb-capture-back"
              onClick={() => setMode('main')}
            >
              <ArrowLeft size={14} />
              <span>返回</span>
            </button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              {hiddenCount > 0 ? (
                <Button variant="text" onClick={() => setShowAllWindows(true)}>
                  更多窗口 ({hiddenCount})
                </Button>
              ) : sources.length > primarySources.length ? (
                <Button variant="text" onClick={() => setShowAllWindows(false)}>
                  仅看屏幕
                </Button>
              ) : null}
              <IconButton
                title="刷新录制源"
                aria-label="刷新录制源"
                disabled={loadingSources}
                onClick={() => void loadSources()}
              >
                <RefreshCw size={14} />
              </IconButton>
            </div>
          </div>

          <div className="wb-capture-grid wb-capture-grid--compact">
            {loadingSources && displayedSources.length === 0 ? (
              <div style={{ gridColumn: '1 / -1', padding: '18px 8px', textAlign: 'center', fontSize: 12, opacity: 0.75 }}>
                正在扫描可录制的屏幕与窗口…
              </div>
            ) : displayedSources.length === 0 ? (
              <div style={{ gridColumn: '1 / -1', padding: '18px 8px', textAlign: 'center', fontSize: 12, opacity: 0.75 }}>
                未检测到可录制的屏幕或窗口，请确认系统录屏权限后点击右上角刷新
              </div>
            ) : (
              displayedSources.map((src) => {
                const selected = src.id === selectedSourceId
                return (
                  <button
                    key={src.id}
                    type="button"
                    className={`wb-capture-source ${selected ? 'wb-capture-source--selected' : ''}`}
                    onClick={() => setSelectedSourceId(src.id)}
                  >
                    <img src={src.thumbnailDataUrl} alt="" />
                    <span>{src.name}</span>
                  </button>
                )
              })
            )}
          </div>

          <div className="wb-capture-rec-footer">
            <label className="wb-check-row" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={includeMic}
                onChange={(e) => setIncludeMic(e.target.checked)}
              />
              <Mic size={13} />
              <span>麦克风</span>
            </label>

            <Button
              variant="filled"
              disabled={busy || !selectedSourceId}
              onClick={() =>
                void runAction(async () => {
                  await onStartRecording(selectedSourceId, includeMic)
                  onClose()
                })
              }
            >
              <Video size={13} />
              开始录屏
            </Button>
          </div>
        </div>
      )}

      <div className="wb-capture-savebar" title={saveDir}>
        <FolderOpen size={14} className="wb-capture-savebar__icon" />
        <span className="wb-capture-savebar__path">{saveDir || '默认下载目录'}</span>
        <button
          type="button"
          className="wb-capture-savebar__btn"
          disabled={busy}
          onClick={() => void runAction(onPickSaveDir)}
        >
          更改
        </button>
        <button
          type="button"
          className="wb-capture-savebar__btn"
          disabled={busy}
          onClick={() => void runAction(onOpenSaveDir)}
        >
          打开
        </button>
      </div>
    </Dialog>
  )
}

interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

export interface CaptureCropOverlayProps {
  imageDataUrl: string | null
  initialDims?: { width: number; height: number } | null
  onClose: () => void
  onCopyDataUrl: (dataUrl: string, dims: { width: number; height: number }) => Promise<void>
  onDownloadDataUrl: (dataUrl: string, dims: { width: number; height: number }) => Promise<void>
  onEditDataUrl: (dataUrl: string, dims: { width: number; height: number }) => void
  onPreviewDataUrl?: (dataUrl: string, dims: { width: number; height: number }) => void
}

export function CaptureCropOverlay({
  imageDataUrl,
  initialDims,
  onClose,
  onCopyDataUrl,
  onDownloadDataUrl,
  onEditDataUrl,
  onPreviewDataUrl,
}: CaptureCropOverlayProps) {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const [selection, setSelection] = useState<CropRect | null>(null)
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const startPointRef = useRef<{ x: number; y: number } | null>(null)
  const movedPastThresholdRef = useRef(false)

  const clampToImageRect = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const rect = imgRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: clientX, y: clientY }
    }
    return {
      x: Math.max(rect.left, Math.min(rect.right, clientX)),
      y: Math.max(rect.top, Math.min(rect.bottom, clientY)),
    }
  }, [])

  const getSelectionNaturalDims = useCallback(
    (sel: CropRect): { width: number; height: number } => {
      const img = imgRef.current
      const rect = img?.getBoundingClientRect()
      if (!img || !rect || rect.width <= 0 || rect.height <= 0 || img.naturalWidth <= 0) {
        return { width: Math.round(sel.w), height: Math.round(sel.h) }
      }
      const scaleX = img.naturalWidth / rect.width
      const scaleY = img.naturalHeight / rect.height
      return {
        width: Math.max(1, Math.round(sel.w * scaleX)),
        height: Math.max(1, Math.round(sel.h * scaleY)),
      }
    },
    [],
  )

  const exportCroppedResult = useCallback((): {
    dataUrl: string
    width: number
    height: number
  } | null => {
    const img = imgRef.current
    if (!img || !selection || selection.w < 4 || selection.h < 4) return null
    const rect = img.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return null
    const clippedLeft = Math.max(rect.left, selection.x)
    const clippedTop = Math.max(rect.top, selection.y)
    const clippedRight = Math.min(rect.right, selection.x + selection.w)
    const clippedBottom = Math.min(rect.bottom, selection.y + selection.h)
    const clippedW = clippedRight - clippedLeft
    const clippedH = clippedBottom - clippedTop
    if (clippedW < 2 || clippedH < 2) return null

    const scaleX = img.naturalWidth / rect.width
    const scaleY = img.naturalHeight / rect.height
    const sx = Math.max(0, Math.min(img.naturalWidth - 1, Math.round((clippedLeft - rect.left) * scaleX)))
    const sy = Math.max(0, Math.min(img.naturalHeight - 1, Math.round((clippedTop - rect.top) * scaleY)))
    const sw = Math.min(img.naturalWidth - sx, Math.round(clippedW * scaleX))
    const sh = Math.min(img.naturalHeight - sy, Math.round(clippedH * scaleY))
    if (sw < 1 || sh < 1) return null
    const canvas = document.createElement('canvas')
    canvas.width = sw
    canvas.height = sh
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
    return { dataUrl: canvas.toDataURL('image/png'), width: sw, height: sh }
  }, [selection])

  const getFullImageDims = useCallback((): { width: number; height: number } => {
    const img = imgRef.current
    return {
      width: img?.naturalWidth || initialDims?.width || 1280,
      height: img?.naturalHeight || initialDims?.height || 720,
    }
  }, [initialDims])

  useEffect(() => {
    if (!imageDataUrl) return
    setSelection(null)
    setBusy(false)
  }, [imageDataUrl])

  useEffect(() => {
    if (!imageDataUrl) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key === 'Enter' && selection && selection.w > 8 && selection.h > 8) {
        e.preventDefault()
        const cropped = exportCroppedResult()
        if (cropped) {
          onClose()
          const openFn = onPreviewDataUrl ?? onEditDataUrl
          openFn(cropped.dataUrl, { width: cropped.width, height: cropped.height })
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [imageDataUrl, selection, exportCroppedResult, onEditDataUrl, onPreviewDataUrl, onClose])

  if (!imageDataUrl) return null

  return (
    <div
      className="wb-crop-overlay"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('.wb-crop-toolbar')) return
        if (e.button !== 0 || busy) return
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId)
        } catch {
          // ignore
        }
        startPointRef.current = clampToImageRect(e.clientX, e.clientY)
        movedPastThresholdRef.current = false
        setDragging(true)
      }}
      onPointerMove={(e) => {
        if (!dragging || !startPointRef.current) return
        const pt = clampToImageRect(e.clientX, e.clientY)
        const dx = pt.x - startPointRef.current.x
        const dy = pt.y - startPointRef.current.y
        if (!movedPastThresholdRef.current && Math.hypot(dx, dy) < 4) {
          return
        }
        movedPastThresholdRef.current = true
        const x = Math.min(startPointRef.current.x, pt.x)
        const y = Math.min(startPointRef.current.y, pt.y)
        const w = Math.abs(dx)
        const h = Math.abs(dy)
        setSelection({ x, y, w, h })
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
          e.currentTarget.releasePointerCapture?.(e.pointerId)
        }
        startPointRef.current = null
        movedPastThresholdRef.current = false
        setDragging(false)
      }}
      onPointerCancel={() => {
        startPointRef.current = null
        movedPastThresholdRef.current = false
        setDragging(false)
      }}
      onDoubleClick={() => {
        if (!selection || selection.w <= 8 || selection.h <= 8) return
        const cropped = exportCroppedResult()
        if (cropped) {
          onClose()
          const openFn = onPreviewDataUrl ?? onEditDataUrl
          openFn(cropped.dataUrl, { width: cropped.width, height: cropped.height })
        }
      }}
    >
      <img ref={imgRef} src={imageDataUrl} alt="" className="wb-crop-image" draggable={false} />
      <div className="wb-crop-hint">拖动框选区域 · 选择复制到剪贴板、下载或编辑 · 双击 / Enter 预览 · Esc 取消</div>

      {selection && selection.w > 2 && selection.h > 2 ? (
        <div
          className="wb-crop-box"
          style={{ left: selection.x, top: selection.y, width: selection.w, height: selection.h }}
        >
          <span className="wb-crop-dims">
            {(() => {
              const nat = getSelectionNaturalDims(selection)
              return `${nat.width} × ${nat.height}`
            })()}
          </span>
        </div>
      ) : null}

      <div className="wb-crop-toolbar">
        {selection && selection.w > 8 && selection.h > 8 ? (
          <>
            <button
              type="button"
              className="wb-crop-btn wb-crop-btn--primary"
              disabled={busy}
              onClick={() => {
                const cropped = exportCroppedResult()
                if (!cropped || busy) return
                setBusy(true)
                void onCopyDataUrl(cropped.dataUrl, {
                  width: cropped.width,
                  height: cropped.height,
                })
                  .then(onClose)
                  .catch(() => undefined)
                  .finally(() => setBusy(false))
              }}
            >
              <Copy size={14} />
              复制到剪贴板
            </button>
            <button
              type="button"
              className="wb-crop-btn"
              disabled={busy}
              onClick={() => {
                const cropped = exportCroppedResult()
                if (!cropped || busy) return
                setBusy(true)
                void onDownloadDataUrl(cropped.dataUrl, {
                  width: cropped.width,
                  height: cropped.height,
                })
                  .then(onClose)
                  .catch(() => undefined)
                  .finally(() => setBusy(false))
              }}
            >
              <Download size={14} />
              下载
            </button>
            <button
              type="button"
              className="wb-crop-btn"
              disabled={busy}
              onClick={() => {
                const cropped = exportCroppedResult()
                if (cropped) {
                  onClose()
                  onEditDataUrl(cropped.dataUrl, {
                    width: cropped.width,
                    height: cropped.height,
                  })
                }
              }}
            >
              <Pencil size={14} />
              编辑
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="wb-crop-btn wb-crop-btn--primary"
              disabled={busy}
              onClick={() => {
                if (busy) return
                setBusy(true)
                void onCopyDataUrl(imageDataUrl, getFullImageDims())
                  .then(onClose)
                  .catch(() => undefined)
                  .finally(() => setBusy(false))
              }}
            >
              <Copy size={14} />
              复制当前屏
            </button>
            <button
              type="button"
              className="wb-crop-btn"
              disabled={busy}
              onClick={() => {
                if (busy) return
                setBusy(true)
                void onDownloadDataUrl(imageDataUrl, getFullImageDims())
                  .then(onClose)
                  .catch(() => undefined)
                  .finally(() => setBusy(false))
              }}
            >
              <Download size={14} />
              下载当前屏
            </button>
            <button
              type="button"
              className="wb-crop-btn"
              disabled={busy}
              onClick={() => {
                const dims = getFullImageDims()
                onClose()
                onEditDataUrl(imageDataUrl, dims)
              }}
            >
              <Pencil size={14} />
              编辑
            </button>
          </>
        )}
        <button type="button" className="wb-crop-btn" disabled={busy} onClick={onClose}>
          <X size={14} />
          取消
        </button>
      </div>
    </div>
  )
}
