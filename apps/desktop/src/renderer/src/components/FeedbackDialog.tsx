import { useEffect, useState } from 'react'
import type {
  FeedbackCategory,
  FeedbackDiagnosticsInfo,
  SubmitFeedbackResult,
} from '@wb/contracts'
import { Badge, Button, Dialog, Input } from '@wb/ui-kit'
import { CheckCircle2, Send } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

const CATEGORY_OPTIONS: Array<{ id: FeedbackCategory; label: string }> = [
  { id: 'bug', label: 'Bug 反馈' },
  { id: 'site-compat', label: '网站兼容问题' },
  { id: 'feature', label: '功能建议' },
  { id: 'other', label: '其他反馈' },
]

export interface FeedbackDialogProps {
  open: boolean
  activeTabUrl?: string
  onClose: () => void
  onToast: (message: string) => void
}

export function FeedbackDialog({
  open,
  activeTabUrl,
  onClose,
  onToast,
}: FeedbackDialogProps) {
  const [category, setCategory] = useState<FeedbackCategory>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [contact, setContact] = useState('')
  const [includePageUrl, setIncludePageUrl] = useState(true)
  const [includeCrashLog, setIncludeCrashLog] = useState(true)
  const [diagnostics, setDiagnostics] = useState<FeedbackDiagnosticsInfo | null>(null)
  const [diagStatus, setDiagStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState<SubmitFeedbackResult | null>(null)

  const hasHttpTabUrl = Boolean(activeTabUrl && /^https?:\/\//i.test(activeTabUrl))

  useEffect(() => {
    if (!open) return
    setCategory('bug')
    setTitle('')
    setDescription('')
    setContact('')
    setIncludePageUrl(true)
    setIncludeCrashLog(true)
    setError(null)
    setSubmitted(null)

    setDiagnostics(null)
    setDiagStatus('loading')

    let cancelled = false
    void window.browserApi
      .getFeedbackDiagnostics()
      .then((info) => {
        if (!cancelled) {
          setDiagnostics(info)
          setDiagStatus('ready')
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDiagnostics(null)
          setDiagStatus('error')
        }
      })
    return () => {
      cancelled = true
    }
  }, [open])

  const canSubmit = title.trim().length >= 2 && description.trim().length >= 4 && !submitting

  const handleSubmit = async (e?: React.FormEvent): Promise<void> => {
    e?.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      const res = await window.browserApi.submitFeedback({
        category,
        title: title.trim(),
        description: description.trim(),
        ...(contact.trim() ? { contact: contact.trim() } : {}),
        ...(hasHttpTabUrl && includePageUrl && activeTabUrl
          ? { pageUrl: activeTabUrl.slice(0, 4096) }
          : {}),
        includeCrashLog: Boolean(diagnostics?.hasCrashLog && includeCrashLog),
      })
      setSubmitted(res)
      onToast(`反馈已提交（追踪编号：${res.referenceId}），感谢您的反馈`)
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="意见反馈 / 问题上报"
      onClose={() => {
        if (!submitting) onClose()
      }}
      footer={
        submitted ? (
          <Button variant="filled" onClick={onClose}>
            完成
          </Button>
        ) : (
          <>
            <Button variant="text" disabled={submitting} onClick={onClose}>
              取消
            </Button>
            <Button variant="filled" disabled={!canSubmit} onClick={() => void handleSubmit()}>
              <Send size={13} />
              {submitting ? '正在提交…' : '提交反馈'}
            </Button>
          </>
        )
      }
    >
      {submitted ? (
        <div className="wb-feedback-success">
          <CheckCircle2 size={30} className="wb-feedback-success__icon" />
          <strong>感谢反馈，已成功提交给开发团队！</strong>
          <p>
            无需登录 GitHub 或配置邮箱，我们已经收到您的反馈并将在后续版本中跟进处理。
          </p>
          <div className="wb-feedback-success__meta">
            <Badge tone="primary">追踪编号：{submitted.referenceId}</Badge>
            <Badge tone="neutral">
              {submitted.channel === 'github' ? '已自动同步至研发工单' : '已直投通知开发者'}
            </Badge>
          </div>
        </div>
      ) : (
        <form className="wb-feedback-form" onSubmit={(e) => void handleSubmit(e)}>
          {error ? <div className="wb-multab-error">{error}</div> : null}

          <div className="wb-field-label">
            <span>问题类型</span>
            <div className="wb-feedback-categories">
              {CATEGORY_OPTIONS.map((opt) => (
                <Button
                  key={opt.id}
                  type="button"
                  aria-pressed={category === opt.id}
                  variant={category === opt.id ? 'filled' : 'outlined'}
                  onClick={() => setCategory(opt.id)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>
          </div>

          <label className="wb-field-label">
            <span>
              简要标题 *
              {title.trim().length > 0 && title.trim().length < 2 ? (
                <em style={{ fontStyle: 'normal', fontWeight: 400, opacity: 0.72 }}>
                  （至少 2 个字）
                </em>
              ) : null}
            </span>
            <Input
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：某视频网站无法播放 / 密码保存提示异常"
            />
          </label>

          <label className="wb-field-label">
            <span>
              详细描述 *
              {description.trim().length > 0 && description.trim().length < 4 ? (
                <em style={{ fontStyle: 'normal', fontWeight: 400, opacity: 0.72 }}>
                  （至少 4 个字）
                </em>
              ) : null}
            </span>
            <textarea
              className="wb-feedback-textarea"
              rows={4}
              maxLength={4000}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="请描述具体现象、复现步骤或期望效果…"
            />
          </label>

          <label className="wb-field-label">
            <span>联系方式（微信 / 邮箱，选填）</span>
            <Input
              value={contact}
              maxLength={120}
              onChange={(e) => setContact(e.target.value)}
              placeholder="方便问题解决后联系您核实"
            />
          </label>

          <div className="wb-feedback-diag">
            <div className="wb-feedback-diag__head">
              <strong>随同附带的诊断信息</strong>
              {diagStatus === 'ready' && diagnostics ? (
                <span>
                  Mulspace v{diagnostics.appVersion} · {diagnostics.platform}
                  {diagnostics.chromeVersion ? ` · Chromium ${diagnostics.chromeVersion}` : ''}
                </span>
              ) : diagStatus === 'error' ? (
                <span>未能读取诊断信息（不影响提交）</span>
              ) : (
                <span>正在读取版本信息…</span>
              )}
            </div>
            {hasHttpTabUrl ? (
              <label className="wb-feedback-check">
                <input
                  type="checkbox"
                  checked={includePageUrl}
                  onChange={(e) => setIncludePageUrl(e.target.checked)}
                />
                <span>附带当前网页地址（已自动脱敏 token / password 等查询参数）</span>
              </label>
            ) : null}
            {diagnostics?.hasCrashLog ? (
              <label className="wb-feedback-check">
                <input
                  type="checkbox"
                  checked={includeCrashLog}
                  onChange={(e) => setIncludeCrashLog(e.target.checked)}
                />
                <span>附带最近运行日志摘要（已自动隐藏本机用户名路径与密钥）</span>
              </label>
            ) : null}
          </div>
        </form>
      )}
    </Dialog>
  )
}
