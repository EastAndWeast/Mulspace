import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { MultabTodoColumn } from '@wb/contracts'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  ListTodo,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react'
import {
  addCardToTodoColumn,
  addTodoColumn,
  clearAllCompletedTodoCards,
  clearCompletedInTodoColumn,
  deleteTodoCard,
  deleteTodoColumn,
  editTodoCard,
  moveTodoCard,
  moveTodoColumn,
  renameTodoColumn,
  TODO_COLUMN_COLORS,
  toggleTodoCard,
} from '../utils/multab-todos.js'

interface MultabTodoBoardProps {
  columns: MultabTodoColumn[]
  onChangeColumns: (next: MultabTodoColumn[]) => void
  onBackHome: () => void
}

interface DragCardRef {
  fromColId: string
  cardId: string
}

export const MultabTodoBoard = memo(function MultabTodoBoard({
  columns,
  onChangeColumns,
  onBackHome,
}: MultabTodoBoardProps) {
  const [draftByCol, setDraftByCol] = useState<Record<string, string>>({})
  const [editingColId, setEditingColId] = useState<string | null>(null)
  const [editingColTitle, setEditingColTitle] = useState('')
  const [editingCard, setEditingCard] = useState<{ colId: string; cardId: string; text: string } | null>(null)

  const [addingColOpen, setAddingColOpen] = useState(false)
  const [newColTitle, setNewColTitle] = useState('')
  const [newColColor, setNewColColor] = useState<string>(TODO_COLUMN_COLORS[0])
  const newColInputRef = useRef<HTMLInputElement | null>(null)

  const [draggingCard, setDraggingCard] = useState<DragCardRef | null>(null)
  const [dropColId, setDropColId] = useState<string | null>(null)
  const [confirmDeleteColId, setConfirmDeleteColId] = useState<string | null>(null)

  useEffect(() => {
    setConfirmDeleteColId(null)
  }, [columns])

  const stats = useMemo(() => {
    let total = 0
    let done = 0
    for (const col of columns) {
      total += col.items.length
      done += col.items.filter((i) => i.done).length
    }
    return { total, done, columnCount: columns.length }
  }, [columns])

  const openNewColForm = (): void => {
    setNewColColor(TODO_COLUMN_COLORS[columns.length % TODO_COLUMN_COLORS.length] ?? TODO_COLUMN_COLORS[0])
    setAddingColOpen(true)
    window.setTimeout(() => newColInputRef.current?.focus(), 20)
  }

  const submitNewColumn = (): void => {
    const clean = newColTitle.trim()
    if (!clean) return
    onChangeColumns(addTodoColumn(columns, clean, newColColor))
    setNewColTitle('')
    setAddingColOpen(false)
  }

  const commitColumnRename = (): void => {
    if (!editingColId) return
    const clean = editingColTitle.trim()
    if (clean) {
      onChangeColumns(renameTodoColumn(columns, editingColId, clean))
    }
    setEditingColId(null)
    setEditingColTitle('')
  }

  const commitCardEdit = (): void => {
    if (!editingCard) return
    const clean = editingCard.text.trim()
    if (clean) {
      onChangeColumns(editTodoCard(columns, editingCard.colId, editingCard.cardId, clean))
    }
    setEditingCard(null)
  }

  return (
    <section className="wb-todo-board" data-multab-todo-board="true" aria-label="多栏待办看板">
      <header className="wb-todo-board__header">
        <div className="wb-todo-board__title-wrap">
          <span className="wb-todo-board__icon" aria-hidden="true">
            <ListTodo size={18} />
          </span>
          <div>
            <div className="wb-todo-board__title-row">
              <h2>待办看板</h2>
              <span className="wb-todo-board__badge">
                已完成 {stats.done} / 共 {stats.total} · {stats.columnCount} 栏
              </span>
            </div>
            <p className="wb-todo-board__subtitle">
              自由新建分栏管理任务，可拖拽或点击箭头在各栏之间流转，与首页「速记 · 待办」实时同步
            </p>
          </div>
        </div>

        <div className="wb-todo-board__actions">
          {stats.done > 0 ? (
            <button
              type="button"
              className="wb-multab__pill-btn"
              onClick={() => onChangeColumns(clearAllCompletedTodoCards(columns))}
              title="清理全部已完成待办"
            >
              <Trash2 size={13} />
              <span>清理已完成 ({stats.done})</span>
            </button>
          ) : null}
          <button
            type="button"
            className="wb-multab__pill-btn"
            data-todo-board-add-col="true"
            onClick={openNewColForm}
          >
            <Plus size={13} />
            <span>新建一栏</span>
          </button>
          <button
            type="button"
            className="wb-multab__pill-btn wb-multab__pill-btn--active"
            onClick={onBackHome}
          >
            <ArrowLeft size={13} />
            <span>返回主页</span>
          </button>
        </div>
      </header>

      <div className="wb-todo-board__columns">
        {columns.map((col, colIdx) => {
          const doneInCol = col.items.filter((i) => i.done).length
          const draft = draftByCol[col.id] ?? ''
          const isDropTarget = dropColId === col.id && draggingCard !== null

          return (
            <div
              key={col.id}
              data-todo-col-id={col.id}
              className={`wb-todo-col ${isDropTarget ? 'is-drop-target' : ''}`}
              onDragOver={(e) => {
                if (!draggingCard) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (dropColId !== col.id) setDropColId(col.id)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropColId((prev) => (prev === col.id ? null : prev))
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (!draggingCard) return
                onChangeColumns(moveTodoCard(columns, draggingCard.fromColId, draggingCard.cardId, col.id))
                setDraggingCard(null)
                setDropColId(null)
              }}
            >
              <div className="wb-todo-col__head">
                <div className="wb-todo-col__head-left">
                  <span
                    className="wb-todo-col__dot"
                    style={{ backgroundColor: col.color ?? TODO_COLUMN_COLORS[0] }}
                  />
                  {editingColId === col.id ? (
                    <input
                      autoFocus
                      className="wb-todo-col__title-input"
                      value={editingColTitle}
                      maxLength={60}
                      onChange={(e) => setEditingColTitle(e.target.value)}
                      onBlur={commitColumnRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          commitColumnRename()
                        } else if (e.key === 'Escape') {
                          e.stopPropagation()
                          setEditingColId(null)
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="wb-todo-col__title"
                      title="点击重命名该栏"
                      onClick={() => {
                        setEditingColId(col.id)
                        setEditingColTitle(col.title)
                      }}
                    >
                      <span>{col.title}</span>
                    </button>
                  )}
                  <span className="wb-todo-col__count">
                    {doneInCol}/{col.items.length}
                  </span>
                </div>

                <div className="wb-todo-col__head-actions">
                  {colIdx > 0 ? (
                    <button
                      type="button"
                      className="wb-todo-col__icon-btn"
                      title="左移一栏"
                      aria-label={`将「${col.title}」左移`}
                      onClick={() => onChangeColumns(moveTodoColumn(columns, col.id, -1))}
                    >
                      <ChevronLeft size={13} />
                    </button>
                  ) : null}
                  {colIdx < columns.length - 1 ? (
                    <button
                      type="button"
                      className="wb-todo-col__icon-btn"
                      title="右移一栏"
                      aria-label={`将「${col.title}」右移`}
                      onClick={() => onChangeColumns(moveTodoColumn(columns, col.id, 1))}
                    >
                      <ChevronRight size={13} />
                    </button>
                  ) : null}
                  {doneInCol > 0 ? (
                    <button
                      type="button"
                      className="wb-todo-col__icon-btn"
                      title="清理本栏已完成"
                      aria-label={`清理「${col.title}」已完成待办`}
                      onClick={() => onChangeColumns(clearCompletedInTodoColumn(columns, col.id))}
                    >
                      <Check size={13} />
                    </button>
                  ) : null}
                  {columns.length > 1 ? (
                    <button
                      type="button"
                      className="wb-todo-col__icon-btn wb-todo-col__icon-btn--danger"
                      title={
                        confirmDeleteColId === col.id
                          ? '再次点击确认删除该栏及其待办'
                          : '删除此栏'
                      }
                      aria-label={
                        confirmDeleteColId === col.id
                          ? `确认删除「${col.title}」栏`
                          : `删除「${col.title}」栏`
                      }
                      style={
                        confirmDeleteColId === col.id
                          ? { width: 'auto', padding: '0 6px', fontSize: 11, fontWeight: 600 }
                          : undefined
                      }
                      onBlur={() =>
                        setConfirmDeleteColId((prev) => (prev === col.id ? null : prev))
                      }
                      onClick={() => {
                        if (col.items.length > 0 && confirmDeleteColId !== col.id) {
                          setConfirmDeleteColId(col.id)
                          return
                        }
                        setConfirmDeleteColId(null)
                        onChangeColumns(deleteTodoColumn(columns, col.id))
                      }}
                    >
                      {confirmDeleteColId === col.id ? '确认删除' : <Trash2 size={13} />}
                    </button>
                  ) : null}
                </div>
              </div>

              <form
                className="wb-multab__todo-add"
                onSubmit={(e) => {
                  e.preventDefault()
                  const clean = draft.trim()
                  if (!clean) return
                  onChangeColumns(addCardToTodoColumn(columns, col.id, clean))
                  setDraftByCol((prev) => ({ ...prev, [col.id]: '' }))
                }}
              >
                <input
                  value={draft}
                  onChange={(e) => setDraftByCol((prev) => ({ ...prev, [col.id]: e.target.value }))}
                  placeholder={`添加到「${col.title}」…`}
                  aria-label={`添加到 ${col.title}`}
                />
                <button type="submit" disabled={!draft.trim()} title="添加">
                  <Plus size={13} />
                </button>
              </form>

              <div className="wb-todo-col__list">
                {col.items.length === 0 ? (
                  <div className="wb-todo-col__empty">暂无待办，可在上方输入或从其他栏拖入</div>
                ) : (
                  col.items.map((card, cardIdx) => {
                    const isEditingThis =
                      editingCard?.colId === col.id && editingCard.cardId === card.id
                    const isDraggingThis =
                      draggingCard?.fromColId === col.id && draggingCard.cardId === card.id

                    return (
                      <div
                        key={card.id}
                        draggable={!isEditingThis}
                        className={`wb-todo-card ${card.done ? 'is-done' : ''} ${
                          isDraggingThis ? 'is-dragging' : ''
                        }`}
                        onDragStart={(e) => {
                          setDraggingCard({ fromColId: col.id, cardId: card.id })
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('text/plain', card.id)
                        }}
                        onDragOver={(e) => {
                          if (!draggingCard) return
                          e.preventDefault()
                          e.stopPropagation()
                          e.dataTransfer.dropEffect = 'move'
                          if (dropColId !== col.id) setDropColId(col.id)
                        }}
                        onDrop={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          if (!draggingCard) return
                          onChangeColumns(
                            moveTodoCard(columns, draggingCard.fromColId, draggingCard.cardId, col.id, cardIdx),
                          )
                          setDraggingCard(null)
                          setDropColId(null)
                        }}
                        onDragEnd={() => {
                          setDraggingCard(null)
                          setDropColId(null)
                        }}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={card.done}
                          className={`wb-multab__todo-box ${card.done ? 'is-checked' : ''}`}
                          onClick={() => onChangeColumns(toggleTodoCard(columns, col.id, card.id))}
                          aria-label={card.done ? `标记未完成：${card.text}` : `标记已完成：${card.text}`}
                        >
                          {card.done ? <Check size={11} strokeWidth={2.8} /> : null}
                        </button>

                        {isEditingThis ? (
                          <input
                            autoFocus
                            className="wb-todo-card__edit-input"
                            value={editingCard.text}
                            onChange={(e) =>
                              setEditingCard((prev) => (prev ? { ...prev, text: e.target.value } : null))
                            }
                            onBlur={commitCardEdit}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                commitCardEdit()
                              } else if (e.key === 'Escape') {
                                e.stopPropagation()
                                setEditingCard(null)
                              }
                            }}
                          />
                        ) : (
                          <span
                            className="wb-todo-card__text"
                            onDoubleClick={() =>
                              setEditingCard({ colId: col.id, cardId: card.id, text: card.text })
                            }
                          >
                            {card.text}
                          </span>
                        )}

                        <div className="wb-todo-card__actions">
                          {colIdx > 0 ? (
                            <button
                              type="button"
                              title={`移到「${columns[colIdx - 1]!.title}」`}
                              aria-label={`移到 ${columns[colIdx - 1]!.title}`}
                              onClick={() =>
                                onChangeColumns(
                                  moveTodoCard(columns, col.id, card.id, columns[colIdx - 1]!.id),
                                )
                              }
                            >
                              <ArrowLeft size={12} />
                            </button>
                          ) : null}
                          {colIdx < columns.length - 1 ? (
                            <button
                              type="button"
                              title={`移到「${columns[colIdx + 1]!.title}」`}
                              aria-label={`移到 ${columns[colIdx + 1]!.title}`}
                              onClick={() =>
                                onChangeColumns(
                                  moveTodoCard(columns, col.id, card.id, columns[colIdx + 1]!.id),
                                )
                              }
                            >
                              <ArrowRight size={12} />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            title="编辑内容"
                            aria-label="编辑内容"
                            onClick={() =>
                              setEditingCard({ colId: col.id, cardId: card.id, text: card.text })
                            }
                          >
                            <Pencil size={11} />
                          </button>
                          <button
                            type="button"
                            className="is-danger"
                            title="删除待办"
                            aria-label={`删除 ${card.text}`}
                            onClick={() => onChangeColumns(deleteTodoCard(columns, col.id, card.id))}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          )
        })}

        {/* Trailing New Column Card */}
        {addingColOpen ? (
          <form
            className="wb-todo-col wb-todo-col--new-form"
            onSubmit={(e) => {
              e.preventDefault()
              submitNewColumn()
            }}
          >
            <div className="wb-todo-col__new-title">新建待办栏</div>
            <input
              ref={newColInputRef}
              value={newColTitle}
              maxLength={60}
              onChange={(e) => setNewColTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  setAddingColOpen(false)
                }
              }}
              placeholder="例如：本周重点 / 待沟通…"
            />
            <div className="wb-todo-col__colors" role="radiogroup" aria-label="选择栏颜色">
              {TODO_COLUMN_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`wb-todo-col__color-dot ${newColColor === c ? 'is-selected' : ''}`}
                  style={{ backgroundColor: c }}
                  onClick={() => setNewColColor(c)}
                  aria-label={`颜色 ${c}`}
                />
              ))}
            </div>
            <div className="wb-todo-col__new-actions">
              <button
                type="button"
                className="wb-multab__pop-cancel"
                onClick={() => setAddingColOpen(false)}
              >
                取消
              </button>
              <button
                type="submit"
                className="wb-multab__pop-submit"
                disabled={!newColTitle.trim()}
              >
                创建一栏
              </button>
            </div>
          </form>
        ) : (
          <button
            type="button"
            className="wb-todo-board__add-col-card"
            onClick={openNewColForm}
          >
            <Plus size={18} />
            <span>新建一栏</span>
          </button>
        )}
      </div>
    </section>
  )
})
