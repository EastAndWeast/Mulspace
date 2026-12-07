import { describe, expect, it } from 'vitest'
import {
  assertBoolean,
  assertFiniteInt,
  assertOptionalString,
  assertSafeId,
  validateAgentAttachments,
  validateAppSettingsPatch,
  validateCaptureMode,
  validateExportCustomPackInput,
  validateMultabPrefsPatch,
  validateOmniboxPopupAction,
  validateOptionalMenuAnchor,
  validateSkillDefinition,
  validateTabZoomMode,
  validateTranslateMode,
  validateUpdateWorkspaceInput,
} from '../ipc-schemas.js'

describe('ipc-schemas', () => {
  it('rejects invalid settings patches and prototype pollution payloads', () => {
    expect(() => validateAppSettingsPatch({ maxLiveTabs: -5 })).toThrow(/IPC 参数校验失败/)
    expect(() => validateAppSettingsPatch({ freezeAfterMs: 'soon' })).toThrow(/IPC 参数校验失败/)
    expect(() => validateAppSettingsPatch({ discardAfterMs: null })).toThrow(/IPC 参数校验失败/)
    expect(() => validateAppSettingsPatch(JSON.parse('{"__proto__":{"polluted":1}}'))).toThrow(
      /非法属性键/,
    )
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined()
  })

  it('rejects invalid workspace, tab, password, skill, and translate IPC arguments', () => {
    expect(() => assertSafeId('../../../etc', 'workspaceId')).toThrow(/IPC 参数校验失败/)
    expect(() => assertSafeId({ toString: 1 }, 'entryId')).toThrow(/IPC 参数校验失败/)
    expect(() => assertOptionalString(null, 'tab.url', { allowEmpty: true })).toThrow(/IPC 参数校验失败/)
    expect(() => assertBoolean('yes', 'tab.activate')).toThrow(/IPC 参数校验失败/)
    expect(() => assertFiniteInt(1e21, 'toIndex', 0, 10_000)).toThrow(/IPC 参数校验失败/)
    expect(() => validateUpdateWorkspaceInput({ isolation: { webrtcPolicy: 'bogus-policy' } })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateUpdateWorkspaceInput({ isolation: { userAgent: { toString: 1 } } })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateSkillDefinition({ id: 'x', name: 'x', promptTemplate: 'p' })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateTranslateMode('"><img src=x onerror=alert(1)>')).toThrow(/IPC 参数校验失败/)
    expect(validateTranslateMode('bilingual')).toBe('bilingual')
  })

  it('validates AI agent attachments and rejects malformed or oversized payloads', () => {
    expect(validateAgentAttachments(undefined)).toEqual([])

    const valid = validateAgentAttachments([
      {
        id: 'att_1',
        kind: 'image',
        name: 'shot.png',
        mimeType: 'image/png',
        sizeBytes: 120,
        dataUrl: 'data:image/png;base64,AAAA',
      },
      {
        id: 'att_2',
        kind: 'text',
        name: 'readme.md',
        mimeType: 'text/markdown',
        sizeBytes: 16,
        textContent: '# Hello',
        truncated: false,
      },
    ])
    expect(valid).toHaveLength(2)
    expect(valid[0]?.kind).toBe('image')
    expect(valid[1]?.textContent).toBe('# Hello')

    // Rejects SVG as image
    expect(() =>
      validateAgentAttachments([
        {
          id: 'att_svg',
          kind: 'image',
          name: 'evil.svg',
          mimeType: 'image/svg+xml',
          sizeBytes: 10,
          dataUrl: 'data:image/svg+xml;base64,AAAA',
        },
      ]),
    ).toThrow(/IPC 参数校验失败/)

    // Rejects MIME mismatch
    expect(() =>
      validateAgentAttachments([
        {
          id: 'att_mismatch',
          kind: 'image',
          name: 'fake.png',
          mimeType: 'image/png',
          sizeBytes: 10,
          dataUrl: 'data:image/jpeg;base64,AAAA',
        },
      ]),
    ).toThrow(/不一致/)

    // Rejects NUL byte in text attachment
    expect(() =>
      validateAgentAttachments([
        {
          id: 'att_bin',
          kind: 'text',
          name: 'bin.txt',
          mimeType: 'text/plain',
          sizeBytes: 10,
          textContent: 'abc\u0000def',
        },
      ]),
    ).toThrow(/NUL/)

    // Rejects more than 6 attachments
    const tooMany = Array.from({ length: 7 }, (_, i) => ({
      id: `att_${i}`,
      kind: 'text',
      name: `f${i}.txt`,
      mimeType: 'text/plain',
      sizeBytes: 1,
      textContent: 'x',
    }))
    expect(() => validateAgentAttachments(tooMany)).toThrow(/数量不能超过/)

    // Rejects prototype pollution
    expect(() =>
      validateAgentAttachments([
        JSON.parse('{"id":"att_p","kind":"text","name":"a.txt","mimeType":"text/plain","sizeBytes":1,"textContent":"a","__proto__":{"polluted":1}}'),
      ]),
    ).toThrow(/非法属性键/)
  })

  it('validates capture mode and captureSaveDir settings patch', () => {
    expect(validateCaptureMode(undefined)).toBe('full-page')
    expect(validateCaptureMode('full-page')).toBe('full-page')
    expect(validateCaptureMode('viewport')).toBe('viewport')
    expect(() => validateCaptureMode('custom')).toThrow(/IPC 参数校验失败/)

    expect(validateAppSettingsPatch({ captureSaveDir: '  /tmp/shots  ' })).toEqual({
      captureSaveDir: '/tmp/shots',
    })
    expect(validateAppSettingsPatch({ captureSaveDir: '' })).toEqual({
      captureSaveDir: undefined,
    })

    expect(
      validateAppSettingsPatch({
        translateTargetLang: 'ja',
        translateMode: 'bilingual',
      }),
    ).toEqual({
      translateTargetLang: 'ja',
      translateMode: 'bilingual',
    })
    expect(() => validateAppSettingsPatch({ translateTargetLang: 'zh-CN;drop' })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateAppSettingsPatch({ translateMode: 'bad-mode' })).toThrow(
      /IPC 参数校验失败/,
    )

    expect(
      validateOmniboxPopupAction({
        type: 'delete-search-history',
        entryId: 'sh_1',
        workspaceId: 'ws_1',
      }),
    ).toEqual({
      type: 'delete-search-history',
      entryId: 'sh_1',
      workspaceId: 'ws_1',
    })
    expect(() =>
      validateOmniboxPopupAction({
        type: 'delete-search-history',
        entryId: '../bad',
        workspaceId: 'ws_1',
      }),
    ).toThrow(/IPC 参数校验失败/)
  })

  it('validates multab widgetLayouts and todoColumns patches', () => {
    const valid = validateMultabPrefsPatch({
      widgetLayouts: {
        notes: { colSpan: 2, heightPx: 360 },
        groups: { colSpan: 1, heightPx: 240 },
      },
      todoColumns: [
        {
          id: 'col_todo',
          title: '待处理',
          color: '#4d86ff',
          createdAt: 1000,
          updatedAt: 1000,
          items: [
            {
              id: 'card_1',
              text: '完成面板测试',
              done: false,
              createdAt: 1000,
              updatedAt: 1000,
            },
          ],
        },
      ],
    })
    expect(valid.widgetLayouts?.notes).toEqual({ colSpan: 2, heightPx: 360 })
    expect(valid.todoColumns).toHaveLength(1)

    expect(() =>
      validateMultabPrefsPatch({ widgetLayouts: { unknown: { colSpan: 1 } } }),
    ).toThrow(/未知组件/)
    expect(() =>
      validateMultabPrefsPatch({ widgetLayouts: { notes: { colSpan: 4 } } }),
    ).toThrow(/colSpan/)
    expect(() =>
      validateMultabPrefsPatch({ widgetLayouts: { notes: { heightPx: 40 } } }),
    ).toThrow(/IPC 参数校验失败/)
    expect(() =>
      validateMultabPrefsPatch({
        todoColumns: [
          {
            id: '../bad',
            title: 'x',
            items: [],
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      }),
    ).toThrow(/IPC 参数校验失败/)

    const pack = validateExportCustomPackInput({
      name: '研发测试服',
      subtitle: '内部联调地址',
      author: 'DevOps',
      categoryIds: ['cat_1', 'cat_1', 'cat_2'],
    })
    expect(pack).toEqual({
      name: '研发测试服',
      subtitle: '内部联调地址',
      author: 'DevOps',
      categoryIds: ['cat_1', 'cat_2'],
    })
    expect(() => validateExportCustomPackInput({ name: '   ', categoryIds: ['cat_1'] })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateExportCustomPackInput({ name: 'test', categoryIds: [] })).toThrow(
      /IPC 参数校验失败/,
    )
    expect(() => validateExportCustomPackInput({ name: 'test', categoryIds: ['../bad'] })).toThrow(
      /IPC 参数校验失败/,
    )

    expect(validateTabZoomMode('in')).toBe('in')
    expect(validateTabZoomMode('out')).toBe('out')
    expect(validateTabZoomMode('reset')).toBe('reset')
    expect(() => validateTabZoomMode('200%')).toThrow(/IPC 参数校验失败/)

    expect(validateOptionalMenuAnchor(undefined)).toBeUndefined()
    expect(validateOptionalMenuAnchor({ x: 68, y: 740 })).toEqual({ x: 68, y: 740 })
    expect(() => validateOptionalMenuAnchor({ x: '68', y: 10 })).toThrow(/IPC 参数校验失败/)
  })
})
