import { describe, expect, it } from 'vitest'
import {
  addTodoToNotes,
  clearCompletedTodosInNotes,
  parseNotesToTodos,
  removeTodoFromNotes,
  serializeTodosToNotes,
  toggleTodoInNotes,
} from '../multab-todos.js'

describe('multab todo notes parser', () => {
  it('parses markdown checklist lines and preserves plain legacy lines as unchecked todos', () => {
    const raw = ['- [ ] 跟进抖音来客退款设置', '- [x] 完成壁纸默认开启验证', '第一条历史速记'].join('\n')
    const todos = parseNotesToTodos(raw)
    expect(todos).toEqual([
      { id: 'todo_0', text: '跟进抖音来客退款设置', done: false, lineIndex: 0 },
      { id: 'todo_1', text: '完成壁纸默认开启验证', done: true, lineIndex: 1 },
      { id: 'todo_2', text: '第一条历史速记', done: false, lineIndex: 2 },
    ])
  })

  it('adds, toggles, removes, clears completed, and serializes todos cleanly', () => {
    let notes = ''
    notes = addTodoToNotes(notes, '准备外贸导航测试')
    notes = addTodoToNotes(notes, '检查搜网页联想')
    expect(notes).toBe('- [ ] 准备外贸导航测试\n- [ ] 检查搜网页联想')

    notes = toggleTodoInNotes(notes, 0)
    expect(parseNotesToTodos(notes)).toMatchObject([
      { text: '准备外贸导航测试', done: true },
      { text: '检查搜网页联想', done: false },
    ])

    notes = toggleTodoInNotes(notes, 0)
    expect(parseNotesToTodos(notes)[0]?.done).toBe(false)

    // Plain line toggled to done becomes `- [x] ...`
    const toggledLegacy = toggleTodoInNotes('普通文本一条', 0)
    expect(toggledLegacy).toBe('- [x] 普通文本一条')

    notes = toggleTodoInNotes(notes, 1)
    expect(clearCompletedTodosInNotes(notes)).toBe('- [ ] 准备外贸导航测试')

    notes = removeTodoFromNotes(notes, 0)
    expect(notes).toBe('- [x] 检查搜网页联想')

    expect(
      serializeTodosToNotes([
        { text: 'A', done: false },
        { text: '  ', done: true },
        { text: 'B', done: true },
      ]),
    ).toBe('- [ ] A\n- [x] B')
  })
})
