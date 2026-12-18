import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_FEATURE_MANIFESTS, FeatureModuleRegistry } from '../module-registry.js'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('FeatureModuleRegistry', () => {
  it('initializes all 7 built-in modules, updates config safely, and persists across reloads', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-mod-reg-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'modules-state.json')

    const onConfigChange = vi.fn()
    const registry = new FeatureModuleRegistry(filePath)
    registry.registerHooks('page-translate', { onConfigChange })
    await registry.init()

    const state = registry.getState()
    expect(state.pureMode).toBe(false)
    expect(state.modules).toHaveLength(BUILTIN_FEATURE_MANIFESTS.length)
    expect(state.modules.every((m) => m.enabled && m.health === 'ok')).toBe(true)

    // Invalid option for select field falls back to default, valid option persists
    await registry.updateConfig('page-translate', {
      defaultTargetLang: 'ja',
      defaultMode: 'invalid-mode' as never,
    })
    expect(onConfigChange).toHaveBeenCalledWith({
      defaultTargetLang: 'ja',
      defaultMode: 'bilingual',
    })

    const reloaded = new FeatureModuleRegistry(filePath)
    await reloaded.init()
    expect(reloaded.getConfig('page-translate')).toEqual({
      defaultTargetLang: 'ja',
      defaultMode: 'bilingual',
    })
  })

  it('toggles pure mode cleanly, preserves pre-pure enabled choices, and updates tab preload flags', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-mod-pure-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'modules-state.json')

    const disabledCalls: string[] = []
    const enabledCalls: string[] = []
    const registry = new FeatureModuleRegistry(filePath)
    registry.registerHooks('chrome-extensions', {
      onDisable: () => {
        disabledCalls.push('chrome-extensions')
      },
      onEnable: () => {
        enabledCalls.push('chrome-extensions')
      },
    })
    await registry.init()

    // Explicitly disable screen-capture first and turn off inline autofill popup
    await registry.setEnabled('screen-capture', false)
    await registry.updateConfig('password-vault', { inlineAutofillPopup: false })
    expect(registry.getTabPreloadFlags()).toEqual({
      passwordCapture: true,
      passwordAutofill: false,
      meetingCopilot: true,
      imTranslator: true,
    })

    // Turn on Pure Mode -> disables every module & turns off preload flags
    const pureState = await registry.setPureMode(true)
    expect(pureState.pureMode).toBe(true)
    expect(pureState.modules.every((m) => !m.enabled)).toBe(true)
    expect(disabledCalls).toContain('chrome-extensions')
    expect(registry.getTabPreloadFlags()).toEqual({
      passwordCapture: false,
      passwordAutofill: false,
      meetingCopilot: false,
      imTranslator: false,
    })

    // Reload from disk while in Pure Mode -> stays in Pure Mode
    const reloaded = new FeatureModuleRegistry(filePath)
    await reloaded.init()
    expect(reloaded.getState().pureMode).toBe(true)
    expect(reloaded.isEnabled('chrome-extensions')).toBe(false)

    // Exit Pure Mode -> restores previously enabled set (screen-capture remains false!)
    const restored = await reloaded.setPureMode(false)
    expect(restored.pureMode).toBe(false)
    expect(reloaded.isEnabled('screen-capture')).toBe(false)
    expect(reloaded.isEnabled('chrome-extensions')).toBe(true)
    expect(reloaded.getTabPreloadFlags()).toEqual({
      passwordCapture: true,
      passwordAutofill: false,
      meetingCopilot: true,
      imTranslator: true,
    })
  })

  it('records degraded health when lifecycle hooks fail or UI reports an error, and resets cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-mod-err-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'modules-state.json')

    // Preserve unknown future fields from disk
    await writeFile(
      filePath,
      JSON.stringify({
        schemaVersion: 1,
        futureCatalogCursor: 'cursor_123',
        modules: {
          'ai-assistant': { enabled: true, config: { autoContextSummary: false } },
        },
      }),
      'utf8',
    )

    const registry = new FeatureModuleRegistry(filePath)
    registry.registerHooks('proxy-manager', {
      onDisable: () => {
        throw new Error('stop timeout')
      },
    })
    await registry.init()

    const afterDisableErr = await registry.setEnabled('proxy-manager', false)
    const proxyRec = afterDisableErr.modules.find((m) => m.manifest.id === 'proxy-manager')
    expect(proxyRec?.health).toBe('degraded')
    expect(proxyRec?.lastError).toBe('stop timeout')

    const afterReport = await registry.reportError('ai-assistant', 'Render crash')
    expect(afterReport.modules.find((m) => m.manifest.id === 'ai-assistant')?.lastError).toBe(
      'Render crash',
    )

    await registry.resetDefaults()
    const reset = registry.getState()
    expect(reset.modules.every((m) => m.enabled && m.health === 'ok' && !m.lastError)).toBe(true)
    expect(registry.getConfig('ai-assistant')).toEqual({ autoContextSummary: true })

    const diskRaw = JSON.parse(await readFile(filePath, 'utf8')) as { futureCatalogCursor?: string }
    expect(diskRaw.futureCatalogCursor).toBe('cursor_123')
  })

  it('preserves 0 enabled modules across Pure Mode toggle when entered with all modules off', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'wb-mod-zero-'))
    tempDirs.push(dir)
    const filePath = join(dir, 'modules-state.json')
    const registry = new FeatureModuleRegistry(filePath)
    await registry.init()

    for (const mod of registry.getState().modules) {
      await registry.setEnabled(mod.manifest.id, false)
    }
    expect(registry.getState().modules.every((m) => !m.enabled)).toBe(true)

    await registry.setPureMode(true)
    const restored = await registry.setPureMode(false)
    expect(restored.pureMode).toBe(false)
    expect(restored.modules.every((m) => !m.enabled)).toBe(true)
  })
})
