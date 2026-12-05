export interface MultabTodoItem {
  id: string
  text: string
  done: boolean
  lineIndex: number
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
