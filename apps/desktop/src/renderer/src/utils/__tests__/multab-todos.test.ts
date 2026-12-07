import { describe, expect, it } from 'vitest'
import {
  addCardToTodoColumn,
  addTodoColumn,
  addTodoToNotes,
  clampWidgetHeight,
  clearAllCompletedTodoCards,
  clearCompletedInTodoColumn,
  clearCompletedTodosInNotes,
  cycleWidgetColSpan,
  deleteTodoCard,
  deleteTodoColumn,
  editTodoCard,
  moveTodoCard,
  moveTodoColumn,
  parseNotesToTodos,
  removeTodoFromNotes,
  renameTodoColumn,
  resolveTodoColumns,
  serializeTodosToNotes,
  toggleTodoCard,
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

  it('resolves legacy notes into multi-column board and supports full column/card mutations', () => {
    const legacyCols = resolveTodoColumns(undefined, '- [ ] 待确认客户需求\n- [x] 已上线版本', 1000)
    expect(legacyCols.map((c) => c.title)).toEqual(['待处理', '进行中', '已完成'])
    expect(legacyCols[0]?.items.map((i) => i.text)).toEqual(['待确认客户需求'])
    expect(legacyCols[2]?.items.map((i) => i.text)).toEqual(['已上线版本'])

    let cols = addTodoColumn(legacyCols, '本周重点', '#a855f7', 1100)
    expect(cols).toHaveLength(4)
    const customColId = cols[3]!.id
    expect(cols[3]!.title).toBe('本周重点')

    cols = renameTodoColumn(cols, customColId, '核心跟进', 1200)
    expect(cols[3]!.title).toBe('核心跟进')

    cols = moveTodoColumn(cols, customColId, -1)
    expect(cols[2]!.id).toBe(customColId)

    cols = addCardToTodoColumn(cols, customColId, '补充测试报告', 1300)
    const addedCardId = cols[2]!.items[0]!.id
    expect(cols[2]!.items[0]!.text).toBe('补充测试报告')

    cols = editTodoCard(cols, customColId, addedCardId, '补充自动化测试报告', 1400)
    expect(cols[2]!.items[0]!.text).toBe('补充自动化测试报告')

    cols = toggleTodoCard(cols, customColId, addedCardId, 1500)
    expect(cols[2]!.items[0]!.done).toBe(true)

    // Move card from customCol to col_doing
    cols = moveTodoCard(cols, customColId, addedCardId, 'col_doing', 0, 1600)
    expect(cols.find((c) => c.id === customColId)!.items).toHaveLength(0)
    expect(cols.find((c) => c.id === 'col_doing')!.items[0]!.id).toBe(addedCardId)

    // Add second card and reorder within column
    cols = addCardToTodoColumn(cols, 'col_doing', '第二条任务', 1700)
    const doingItems = cols.find((c) => c.id === 'col_doing')!.items
    expect(doingItems).toHaveLength(2)
    cols = moveTodoCard(cols, 'col_doing', doingItems[1]!.id, 'col_doing', 0, 1800)
    expect(cols.find((c) => c.id === 'col_doing')!.items[0]!.id).toBe(doingItems[1]!.id)

    cols = clearCompletedInTodoColumn(cols, 'col_doing')
    expect(cols.find((c) => c.id === 'col_doing')!.items.every((i) => !i.done)).toBe(true)

    cols = clearAllCompletedTodoCards(cols)
    expect(cols.every((c) => c.items.every((i) => !i.done))).toBe(true)

    cols = deleteTodoCard(cols, 'col_todo', 'card_legacy_0')
    expect(cols.find((c) => c.id === 'col_todo')!.items).toHaveLength(0)

    cols = deleteTodoColumn(cols, customColId)
    expect(cols).toHaveLength(3)

    // Guard against deleting last remaining column
    let single = deleteTodoColumn(cols, 'col_doing')
    single = deleteTodoColumn(single, 'col_done')
    expect(single).toHaveLength(1)
    expect(deleteTodoColumn(single, single[0]!.id)).toHaveLength(1)

    expect(clampWidgetHeight(50)).toBe(180)
    expect(clampWidgetHeight(999)).toBe(680)
    expect(clampWidgetHeight(320.4)).toBe(320)
    expect(cycleWidgetColSpan(undefined)).toBe(2)
    expect(cycleWidgetColSpan(1)).toBe(2)
    expect(cycleWidgetColSpan(2)).toBe(3)
    expect(cycleWidgetColSpan(3)).toBe(1)
  })
})
