import { useEffect, useState } from 'react'
import type {
  ApplyMultabRolePacksResult,
  MultabRolePackId,
  MultabRolePackInfo,
} from '@wb/contracts'
import { Button, Dialog } from '@wb/ui-kit'
import { Building2, Check, Compass, Globe, Layout, Terminal } from 'lucide-react'
import { formatIpcError } from '../utils/format-error.js'

export interface RolePacksDialogProps {
  open: boolean
  packs: MultabRolePackInfo[]
  appliedPackIds: MultabRolePackId[]
  onClose: () => void
  onApply: (packIds: MultabRolePackId[]) => Promise<ApplyMultabRolePacksResult>
}

function RolePackIcon({ icon }: { icon: string }) {
  if (icon === 'globe') return <Globe size={18} strokeWidth={1.9} />
  if (icon === 'hotel') return <Building2 size={18} strokeWidth={1.9} />
  if (icon === 'terminal') return <Terminal size={18} strokeWidth={1.9} />
  if (icon === 'layout') return <Layout size={18} strokeWidth={1.9} />
  return <Compass size={18} strokeWidth={1.9} />
}

export function RolePacksDialog({
  open,
  packs,
  appliedPackIds,
  onClose,
  onApply,
}: RolePacksDialogProps) {
  const [selected, setSelected] = useState<MultabRolePackId[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setError(null)
    setBusy(false)
    setSelected([])
  }, [open])

  const togglePack = (id: MultabRolePackId): void => {
    setSelected((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    )
  }

  const handleConfirm = async (): Promise<void> => {
    if (selected.length === 0 || busy) return
    setBusy(true)
    setError(null)
    try {
      await onApply(selected)
      onClose()
    } catch (err) {
      setError(formatIpcError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="按角色定制推荐导航"
      onClose={onClose}
      footer={
        <>
          <Button variant="text" onClick={onClose} disabled={busy}>
            暂不添加
          </Button>
          <Button
            variant="filled"
            disabled={selected.length === 0 || busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? '正在追加…' : `追加到我的导航（已选 ${selected.length} 个）`}
          </Button>
        </>
      }
    >
      <div className="wb-role-packs-intro">
        选择符合你工作场景的网址合集，一键追加到左侧标签栏；同分组内相同网址会自动去重，绝不覆盖或删除你的已有收藏。
      </div>
      {error ? <div className="wb-multab-error">{error}</div> : null}

      <div className="wb-role-packs-grid">
        {packs.map((pack) => {
          const isSelected = selected.includes(pack.id)
          const isApplied = appliedPackIds.includes(pack.id)
          return (
            <button
              key={pack.id}
              type="button"
              className={`wb-role-pack-card ${isSelected ? 'wb-role-pack-card--selected' : ''}`}
              onClick={() => togglePack(pack.id)}
            >
              <div className="wb-role-pack-card__head">
                <span className="wb-role-pack-card__icon">
                  <RolePackIcon icon={pack.icon} />
                </span>
                <div className="wb-role-pack-card__titles">
                  <div className="wb-role-pack-card__name-row">
                    <strong>{pack.name}</strong>
                    {isApplied ? (
                      <span className="wb-role-pack-card__badge">已添加</span>
                    ) : null}
                  </div>
                  <span>{pack.subtitle}</span>
                </div>
                <span
                  className={`wb-role-pack-card__check ${
                    isSelected ? 'wb-role-pack-card__check--on' : ''
                  }`}
                  aria-hidden="true"
                >
                  {isSelected ? <Check size={13} strokeWidth={2.5} /> : null}
                </span>
              </div>

              <div className="wb-role-pack-card__cats">
                {pack.categories.map((cat) => (
                  <div key={cat.name} className="wb-role-pack-card__cat">
                    <span className="wb-role-pack-card__cat-name">
                      {cat.name} ({cat.itemCount})
                    </span>
                    <span className="wb-role-pack-card__samples">
                      {cat.sampleTitles.join(' · ')}
                    </span>
                  </div>
                ))}
              </div>
            </button>
          )
        })}
      </div>
    </Dialog>
  )
}
