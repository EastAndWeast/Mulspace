import { describe, expect, it } from 'vitest'
import {
  assertBoolean,
  assertFiniteInt,
  assertOptionalString,
  assertSafeId,
  validateAppSettingsPatch,
  validateSkillDefinition,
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
})
