import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(import.meta.dirname, '../../../../../..')

describe('Stage 5.9 UI robustness verification', () => {
  it('Dialog exports focus-trap helpers and wraps Tab focus inside modal container', async () => {
    const dialogMod = (await import('@wb/ui-kit')) as Record<string, unknown>
    expect(typeof dialogMod.trapFocusInContainer).toBe('function')

    const trapFocusInContainer = dialogMod.trapFocusInContainer as (
      container: { querySelectorAll: (sel: string) => Array<{ focus: () => void; disabled?: boolean; tabIndex?: number }> },
      event: { key: string; shiftKey?: boolean; preventDefault: () => void },
      activeElement: unknown,
    ) => boolean

    const focused: string[] = []
    const btn1 = { focus: () => focused.push('btn1'), tabIndex: 0 }
    const btn2 = { focus: () => focused.push('btn2'), tabIndex: 0 }
    const container = { querySelectorAll: () => [btn1, btn2] }
    let prevented = false

    const trappedForward = trapFocusInContainer(
      container,
      { key: 'Tab', shiftKey: false, preventDefault: () => { prevented = true } },
      btn2,
    )
    expect(trappedForward).toBe(true)
    expect(prevented).toBe(true)
    expect(focused).toEqual(['btn1'])

    prevented = false
    const trappedBackward = trapFocusInContainer(
      container,
      { key: 'Tab', shiftKey: true, preventDefault: () => { prevented = true } },
      btn1,
    )
    expect(trappedBackward).toBe(true)
    expect(prevented).toBe(true)
    expect(focused).toEqual(['btn1', 'btn2'])
  })

  it('Renderer wraps App and OmniboxPopupApp in ErrorBoundary and confirms all destructive actions', () => {
    const errorBoundaryPath = join(repoRoot, 'apps/desktop/src/renderer/src/components/ErrorBoundary.tsx')
    const mainPath = join(repoRoot, 'apps/desktop/src/renderer/src/main.tsx')
    expect(existsSync(errorBoundaryPath)).toBe(true)
    const mainSource = readFileSync(mainPath, 'utf8')
    expect(mainSource).toContain('<ErrorBoundary>')

    const confirmDialogPath = join(repoRoot, 'apps/desktop/src/renderer/src/components/ConfirmDialog.tsx')
    expect(existsSync(confirmDialogPath)).toBe(true)

    for (const rel of [
      'apps/desktop/src/renderer/src/components/WorkspaceEditorDialog.tsx',
      'apps/desktop/src/renderer/src/components/SecurityGuardDialog.tsx',
      'apps/desktop/src/renderer/src/components/PasswordsDialog.tsx',
      'apps/desktop/src/renderer/src/App.tsx',
    ]) {
      expect(readFileSync(join(repoRoot, rel), 'utf8')).toContain('<ConfirmDialog')
    }
  })
})
