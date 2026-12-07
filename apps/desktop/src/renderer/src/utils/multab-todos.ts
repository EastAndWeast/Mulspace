import type { MultabTodoCard, MultabTodoColumn, MultabWidgetColSpan } from '@wb/contracts'

export interface MultabTodoItem {
  id: string
  text: string
  done: boolean
  lineIndex: number
}

export const TODO_COLUMN_COLORS = [
  '#4d86ff',
  '#f59e0b',
  '#10b981',
  '#a855f7',
  '#ec4899',
  '#06b6d4',
  '#f97316',
] as const

export const WIDGET_MIN_HEIGHT = 180
export const WIDGET_MAX_HEIGHT = 680

export function clampWidgetHeight(px: number): number {
  if (!Number.isFinite(px)) return WIDGET_MIN_HEIGHT
  return Math.max(WIDGET_MIN_HEIGHT, Math.min(WIDGET_MAX_HEIGHT, Math.round(px)))
}

export function cycleWidgetColSpan(current?: MultabWidgetColSpan): MultabWidgetColSpan {
  if (current === 1 || current === undefined) return 2
  if (current === 2) return 3
  return 1
}

function makeTodoSafeId(prefix: 'col' | 'card'): string {
  const rand = Math.random().toString(36).slice(2, 7)
  return `${prefix}_${Date.now().toString(36)}_${rand}`
}

export function resolveTodoColumns(
  columns?: MultabTodoColumn[],
  legacyNotes?: string,
  now = Date.now(),
): MultabTodoColumn[] {
  if (columns && columns.length > 0) {
    return columns
  }
  const legacyItems = parseNotesToTodos(legacyNotes ?? '')
  const todoCards: MultabTodoCard[] = []
  const doneCards: MultabTodoCard[] = []
  legacyItems.forEach((item, idx) => {
    const card: MultabTodoCard = {
      id: `card_legacy_${idx}`,
      text: item.text,
      done: item.done,
      createdAt: now,
      updatedAt: now,
    }
    if (item.done) {
      doneCards.push(card)
    } else {
      todoCards.push(card)
    }
  })
  return [
    {
      id: 'col_todo',
      title: '待处理',
      color: TODO_COLUMN_COLORS[0],
      items: todoCards,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'col_doing',
      title: '进行中',
      color: TODO_COLUMN_COLORS[1],
      items: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'col_done',
      title: '已完成',
      color: TODO_COLUMN_COLORS[2],
      items: doneCards,
      createdAt: now,
      updatedAt: now,
    },
  ]
}

export function addTodoColumn(
  columns: MultabTodoColumn[],
  title: string,
  color?: string,
  now = Date.now(),
): MultabTodoColumn[] {
  const cleanTitle = title.trim().slice(0, 60)
  if (!cleanTitle || columns.length >= 24) return columns
  const fallbackColor = TODO_COLUMN_COLORS[columns.length % TODO_COLUMN_COLORS.length]
  const nextCol: MultabTodoColumn = {
    id: makeTodoSafeId('col'),
    title: cleanTitle,
    color: color ?? fallbackColor,
    items: [],
    createdAt: now,
    updatedAt: now,
  }
  return [...columns, nextCol]
}

export function renameTodoColumn(
  columns: MultabTodoColumn[],
  columnId: string,
  title: string,
  now = Date.now(),
): MultabTodoColumn[] {
  const cleanTitle = title.trim().slice(0, 60)
  if (!cleanTitle) return columns
  return columns.map((col) =>
    col.id === columnId ? { ...col, title: cleanTitle, updatedAt: now } : col,
  )
}

export function deleteTodoColumn(columns: MultabTodoColumn[], columnId: string): MultabTodoColumn[] {
  if (columns.length <= 1) return columns
  return columns.filter((col) => col.id !== columnId)
}

export function moveTodoColumn(
  columns: MultabTodoColumn[],
  columnId: string,
  direction: -1 | 1,
): MultabTodoColumn[] {
  const idx = columns.findIndex((col) => col.id === columnId)
  if (idx < 0) return columns
  const nextIdx = idx + direction
  if (nextIdx < 0 || nextIdx >= columns.length) return columns
  const copy = [...columns]
  const [picked] = copy.splice(idx, 1)
  copy.splice(nextIdx, 0, picked!)
  return copy
}

export function addCardToTodoColumn(
  columns: MultabTodoColumn[],
  columnId: string,
  text: string,
  now = Date.now(),
): MultabTodoColumn[] {
  const clean = text.replace(/\r?\n/g, ' ').trim().slice(0, 500)
  if (!clean) return columns
  return columns.map((col) => {
    if (col.id !== columnId || col.items.length >= 300) return col
    const card: MultabTodoCard = {
      id: makeTodoSafeId('card'),
      text: clean,
      done: false,
      createdAt: now,
      updatedAt: now,
    }
    return {
      ...col,
      items: [card, ...col.items],
      updatedAt: now,
    }
  })
}

export function toggleTodoCard(
  columns: MultabTodoColumn[],
  columnId: string,
  cardId: string,
  now = Date.now(),
): MultabTodoColumn[] {
  return columns.map((col) => {
    if (col.id !== columnId) return col
    return {
      ...col,
      items: col.items.map((item) =>
        item.id === cardId ? { ...item, done: !item.done, updatedAt: now } : item,
      ),
      updatedAt: now,
    }
  })
}

export function editTodoCard(
  columns: MultabTodoColumn[],
  columnId: string,
  cardId: string,
  text: string,
  now = Date.now(),
): MultabTodoColumn[] {
  const clean = text.replace(/\r?\n/g, ' ').trim().slice(0, 500)
  if (!clean) return columns
  return columns.map((col) => {
    if (col.id !== columnId) return col
    return {
      ...col,
      items: col.items.map((item) =>
        item.id === cardId ? { ...item, text: clean, updatedAt: now } : item,
      ),
      updatedAt: now,
    }
  })
}

export function deleteTodoCard(
  columns: MultabTodoColumn[],
  columnId: string,
  cardId: string,
): MultabTodoColumn[] {
  return columns.map((col) =>
    col.id === columnId ? { ...col, items: col.items.filter((item) => item.id !== cardId) } : col,
  )
}

export function moveTodoCard(
  columns: MultabTodoColumn[],
  fromColId: string,
  cardId: string,
  toColId: string,
  targetIndex?: number,
  now = Date.now(),
): MultabTodoColumn[] {
  const sourceCol = columns.find((col) => col.id === fromColId)
  const targetCol = columns.find((col) => col.id === toColId)
  if (!sourceCol || !targetCol) return columns
  const sourceIdx = sourceCol.items.findIndex((item) => item.id === cardId)
  if (sourceIdx < 0) return columns
  const pickedCard = sourceCol.items[sourceIdx]!

  if (fromColId === toColId) {
    const nextItems = [...sourceCol.items]
    nextItems.splice(sourceIdx, 1)
    const rawIdx = targetIndex ?? nextItems.length
    const clampedIdx = Math.max(0, Math.min(nextItems.length, rawIdx))
    nextItems.splice(clampedIdx, 0, { ...pickedCard, updatedAt: now })
    return columns.map((col) =>
      col.id === fromColId ? { ...col, items: nextItems, updatedAt: now } : col,
    )
  }

  if (targetCol.items.length >= 300) return columns

  return columns.map((col) => {
    if (col.id === fromColId) {
      return {
        ...col,
        items: col.items.filter((item) => item.id !== cardId),
        updatedAt: now,
      }
    }
    if (col.id === toColId) {
      const nextItems = [...col.items]
      const clampedIdx = Math.max(0, Math.min(nextItems.length, targetIndex ?? nextItems.length))
      nextItems.splice(clampedIdx, 0, { ...pickedCard, updatedAt: now })
      return {
        ...col,
        items: nextItems,
        updatedAt: now,
      }
    }
    return col
  })
}

export function clearCompletedInTodoColumn(
  columns: MultabTodoColumn[],
  columnId: string,
): MultabTodoColumn[] {
  return columns.map((col) =>
    col.id === columnId ? { ...col, items: col.items.filter((item) => !item.done) } : col,
  )
}

export function clearAllCompletedTodoCards(columns: MultabTodoColumn[]): MultabTodoColumn[] {
  return columns.map((col) => ({
    ...col,
    items: col.items.filter((item) => !item.done),
  }))
}

const CHECKBOX_LINE_RE = /^[-*]\s+\[([ xX])\]\s*(.*)$/

export function parseNotesToTodos(notes: string): MultabTodoItem[] {
  if (!notes) return []
  const lines = notes.split(/\r?\n/)
  const out: MultabTodoItem[] = []
  lines.forEach((rawLine, lineIndex) => {
    const trimmed = rawLine.trim()
    if (!trimmed) return
    const match = CHECKBOX_LINE_RE.exec(trimmed)
    if (match) {
      const text = match[2]!.trim()
      if (!text) return
      out.push({
        id: `todo_${lineIndex}`,
        text,
        done: match[1]!.toLowerCase() === 'x',
        lineIndex,
      })
      return
    }
    out.push({
      id: `todo_${lineIndex}`,
      text: trimmed,
      done: false,
      lineIndex,
    })
  })
  return out
}

export function serializeTodosToNotes(todos: Array<{ text: string; done: boolean }>): string {
  return todos
    .map((item) => ({
      text: item.text.trim(),
      done: Boolean(item.done),
    }))
    .filter((item) => item.text.length > 0)
    .map((item) => `- [${item.done ? 'x' : ' '}] ${item.text}`)
    .join('\n')
}

export function addTodoToNotes(notes: string, text: string): string {
  const clean = text.replace(/\r?\n/g, ' ').trim()
  if (!clean) return notes
  const prefix = notes.trimEnd()
  return prefix ? `${prefix}\n- [ ] ${clean}` : `- [ ] ${clean}`
}

export function toggleTodoInNotes(notes: string, lineIndex: number): string {
  const lines = notes.split(/\r?\n/)
  if (lineIndex < 0 || lineIndex >= lines.length) return notes
  const rawLine = lines[lineIndex]!.trim()
  if (!rawLine) return notes
  const match = CHECKBOX_LINE_RE.exec(rawLine)
  if (match) {
    const nextDone = match[1]!.toLowerCase() !== 'x'
    const text = match[2]!.trim()
    lines[lineIndex] = `- [${nextDone ? 'x' : ' '}] ${text}`
  } else {
    lines[lineIndex] = `- [x] ${rawLine}`
  }
  return lines.join('\n')
}

export function removeTodoFromNotes(notes: string, lineIndex: number): string {
  const lines = notes.split(/\r?\n/)
  if (lineIndex < 0 || lineIndex >= lines.length) return notes
  lines.splice(lineIndex, 1)
  return lines.join('\n').replace(/^\n+|\n+$/g, '')
}

export function clearCompletedTodosInNotes(notes: string): string {
  const lines = notes.split(/\r?\n/)
  const kept = lines.filter((rawLine) => {
    const trimmed = rawLine.trim()
    if (!trimmed) return false
    const match = CHECKBOX_LINE_RE.exec(trimmed)
    return !(match && match[1]!.toLowerCase() === 'x')
  })
  return kept.join('\n')
}
